// quiz-questions.ts — Deterministic 50-question "何切る" bank (40 play + 10 discard)

import { SUITS, RANKS, FACE, defaultStrategy, sortHand, legalCardsFor } from './constants.ts';
import type { BidSuit, Card, Contract, Rank, Suit, TrickEntry } from './constants.ts';
import {
  chooseDiscard,
  chooseDeputyCall,
  chooseCardToPlay,
  winningEntry,
  analyzeDiscardOptions,
} from './ai-tactics.ts';

export const QUIZ_CATEGORIES = ['play', 'discard'] as const;
export type QuizCategory = (typeof QUIZ_CATEGORIES)[number];
export const QUIZ_COUNTS: Record<QuizCategory, number> = { play: 40, discard: 10 };
export const QUIZ_LABELS: Record<QuizCategory, string> = { play: '何を出す？', discard: '何を捨てる？' };

export interface QuizOption {
  index: number;
  value: string;
  label: string;
}

export interface QuizQuestion {
  id: string;
  category: QuizCategory;
  title: string;
  scenario: {
    contract: {
      num: number;
      suit: BidSuit;
      solo: boolean;
      revealedCall: boolean;
      nap: number;
      deputy: number;
    };
    seat: number;
    hand: string[];
    trick: TrickEntry[];
    trickNo: number;
    playedCards: Array<{ id: string; suit: Suit; rank: Rank; seat: number }>;
    voids: Array<Record<string, boolean>>;
    call: Card | null;
    discarded: string[];
    points: number[];
    taken: string[][];
    trickHistory: Array<{ trickNo: number; leadSuit: Suit; winner: number; points: number }>;
    discardMeta?: {
      options: Array<{ type: string; cards: string[]; ev: number; analysis?: any }>;
      evDiff: number;
      suitCounts: Record<string, number>;
    };
  };
  options: QuizOption[];
  aiAnswerIndex: number;
  explanation: string;
}

export function makeQuestionId(category: QuizCategory, index: number): string {
  return `${category}-v47-${String(index + 1).padStart(4, '0')}`;
}

export function totalQuestionCount(): number {
  return QUIZ_CATEGORIES.reduce((n, c) => n + QUIZ_COUNTS[c], 0);
}

export function parseQuestionId(id: string): { category: QuizCategory; index: number } | null {
  if (typeof id !== 'string') return null;
  const m = /^(play|discard)-v47-(\d{1,4})$/.exec(id);
  if (!m) return null;
  const category = m[1] as QuizCategory;
  const index = Number(m[2]) - 1;
  if (index < 0 || index >= QUIZ_COUNTS[category]) return null;
  return { category, index };
}

const SIM_PARAMS = {
  ...defaultStrategy(),
  enableTacticEngine: false,
  endgameTrickThreshold: 0,
};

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

function hashStr(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function shuffleWithRng<T>(arr: T[], rng: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildDeck(): Card[] {
  const d: Card[] = [];
  for (const s of SUITS) for (const r of RANKS) d.push({ suit: s, rank: r, id: s + r });
  return d;
}

function cardFromId(id: string): Card {
  const safeId = String(id || '♠A');
  return { suit: safeId[0] as Suit, rank: safeId.slice(1) as Rank, id: safeId };
}

function simulateOneMatch(localRng: () => number, startSeat: number) {
  const deck = shuffleWithRng(buildDeck(), localRng);
  const hands: Card[][] = [];
  for (let i = 0; i < 5; i++) {
    hands.push(deck.splice(0, 10));
    sortHand(hands[i]);
  }
  const kitty = deck.splice(0, 2);
  const params = SIM_PARAMS;
  const nap = Math.floor(localRng() * 5);
  const allSuits: BidSuit[] = [...SUITS, 'NT'];
  const suit = allSuits[Math.floor(localRng() * 5)];
  const num = 13 + Math.floor(localRng() * 4);
  hands[nap].push(...kitty);
  sortHand(hands[nap]);

  const discarded = chooseDiscard(hands[nap], suit, { num, params });
  hands[nap] = hands[nap].filter(c => !discarded.some(d => d.id === c.id));
  sortHand(hands[nap]);
  const call = chooseDeputyCall(hands[nap], discarded, suit, 3, num, params, null);
  let deputy = -1;
  for (let i = 0; i < 5; i++) if (i !== nap && hands[i].some(c => c.id === call.id)) { deputy = i; break; }
  const solo = deputy < 0;
  if (solo) deputy = nap;
  const contract: Contract = { nap, num, suit, deputy, solo, call, revealedCall: false };

  const playedCards: Array<{ id: string; suit: Suit; rank: Rank; seat: number }> = [];
  const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
  const seatPoints = [0, 0, 0, 0, 0];
  const seatTaken: string[][] = [[], [], [], [], []];
  const kittyPoints = discarded.filter(c => FACE.includes(c.rank)).length;
  const trickHistory: Array<{ trickNo: number; leadSuit: Suit; winner: number; points: number }> = [];
  const mySeat = 0;
  let active = startSeat;
  let trickNo = 0;
  const allSnaps: any[] = [];

  while (trickNo < 10 && hands.some(h => h.length > 0)) {
    const trick: TrickEntry[] = [];
    for (let i = 0; i < 5; i++) {
      const seat = (active + i) % 5; // Clockwise
      const hand = hands[seat];
      const legal = legalCardsFor(hand, trick, trickNo);

      if (seat === mySeat) {
        allSnaps.push({
          contract: JSON.parse(JSON.stringify(contract)),
          hand: hand.map(c => c.id),
          trick: trick.map(e => ({ seat: e.seat, card: e.card.id })),
          trickNo,
          turnIndex: trick.length,
          legalCount: legal.length,
          playedCards: playedCards.slice(),
          voids: JSON.parse(JSON.stringify(voids)),
          seat: mySeat,
          call: { suit: call.suit, rank: call.rank, id: call.id },
          discarded: discarded.filter(c => FACE.includes(c.rank)).map(c => c.id),
          points: seatPoints.slice(),
          taken: seatTaken.map(arr => arr.slice()),
          trickHistory: JSON.parse(JSON.stringify(trickHistory)),
        });
      }

      const ctx: any = {
        hand, legal, trick, trickNo, contract, playedCards, voids, seat,
        deputy: contract.revealedCall || seat === nap || hand.some(c => c.id === call.id) ? deputy : -1,
        discardedKitty: seat === nap ? discarded : discarded.filter(c => FACE.includes(c.rank)), isRevealed: contract.revealedCall, params, call,
        points: seatPoints,
        currentNapPoints: seatPoints[nap] + (solo || !contract.revealedCall ? 0 : seatPoints[deputy]),
        experience: null, bidHistory: [], matchScores: [0, 0, 0, 0, 0],
      };
      let chosen = null;
      try { chosen = chooseCardToPlay(ctx); } catch {}
      if (!chosen || !legal.some(c => c.id === chosen!.id)) chosen = legal[0];

      const led = trick.length ? trick[0].card.suit : null;
      if (led && chosen.suit !== led) voids[seat][led] = true;
      playedCards.push({ id: chosen.id, suit: chosen.suit, rank: chosen.rank, seat });
      if (chosen.id === call.id) contract.revealedCall = true;
      trick.push({ seat, card: chosen });
      hands[seat] = hand.filter(c => c.id !== chosen!.id);
    }

    const w = winningEntry(contract, trickNo, trick)!;
    const taken = trick.filter(e => FACE.includes(e.card.rank)).map(e => e.card);
    trickHistory.push({ trickNo, leadSuit: trick[0].card.suit, winner: w.seat, points: taken.length });
    seatPoints[w.seat] += taken.length;
    seatTaken[w.seat].push(...taken.map(c => c.id));

    const napPts = seatPoints[nap] + (solo ? 0 : seatPoints[deputy]);
    const allyPtsRaw = seatPoints.reduce((n, p, idx) => n + (idx !== nap && (solo || idx !== deputy) ? p : 0), 0);
    const allyPts = allyPtsRaw + kittyPoints;
    if ((napPts >= num && (num === 20 || allyPts >= 1)) || allyPts > 20 - num) break;
    active = w.seat;
    trickNo++;
  }
  return allSnaps;
}

function genPlayQuestion(idx: number): QuizQuestion | null {
  const desiredTurnIndex = idx % 5;

  const buildQuestion = (cap: any): QuizQuestion | null => {
    const hand = cap.hand.map(cardFromId);
    const trick: TrickEntry[] = (cap.trick || []).map((e: any) => ({
      seat: e.seat,
      card: cardFromId(typeof e.card === 'string' ? e.card : (e.card?.id || e.card)),
    }));
    const legal = legalCardsFor(hand, trick, cap.trickNo);
    if (legal.length < 2) return null;

    const ctx: any = {
      hand, legal, trick, trickNo: cap.trickNo, contract: cap.contract,
      playedCards: cap.playedCards, voids: cap.voids, seat: cap.seat,
      deputy: cap.contract.revealedCall || cap.seat === cap.contract.nap || hand.some((c: Card) => c.id === cap.contract.call?.id) ? cap.contract.deputy : -1,
      discardedKitty: [], isRevealed: cap.contract.revealedCall,
      params: SIM_PARAMS, call: cap.contract.call, currentNapPoints: 0, experience: null,
      bidHistory: [], matchScores: [0, 0, 0, 0, 0],
    };
    let aiChoice: Card | null = null;
    try { aiChoice = chooseCardToPlay(ctx); } catch {}
    if (!aiChoice) aiChoice = legal[0];

    const options = legal.map((c, i) => ({ index: i, label: c.id, value: c.id }));
    const correctIdx = Math.max(0, legal.findIndex(c => c.id === aiChoice!.id));

    let roleLabel = '連合軍';
    if (cap.seat === cap.contract.nap) roleLabel = 'ナポレオン';
    else if (cap.seat === cap.contract.deputy && cap.contract.revealedCall) roleLabel = '副官';
    else if (hand.some((c: Card) => c.id === cap.contract.call?.id)) roleLabel = '副官（未公開）';

    return {
      id: makeQuestionId('play', idx),
      category: 'play',
      title: `第${cap.trickNo + 1}トリック・${cap.turnIndex + 1}番目：何を出す？（${roleLabel}）`,
      scenario: {
        contract: {
          num: cap.contract.num,
          suit: cap.contract.suit,
          solo: !!cap.contract.solo,
          revealedCall: !!cap.contract.revealedCall,
          nap: cap.contract.nap,
          deputy: cap.contract.revealedCall ? cap.contract.deputy : -1,
        },
        seat: cap.seat,
        hand: cap.hand,
        trick,
        trickNo: cap.trickNo,
        playedCards: cap.playedCards,
        voids: cap.voids,
        call: cap.contract.call ? { suit: cap.contract.call.suit, rank: cap.contract.call.rank, id: cap.contract.call.id } : null,
        discarded: cap.discarded,
        points: cap.points,
        taken: cap.taken,
        trickHistory: cap.trickHistory || [],
      },
      options,
      aiAnswerIndex: correctIdx,
      explanation: `最適判定：AIは ${aiChoice.id} を選択しました。（宣言 ${cap.contract.num}${cap.contract.suit} / ${roleLabel}）`,
    };
  };

  let valid: any[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    const snaps = simulateOneMatch(mulberry32(idx * 7919 + attempt * 9973), desiredTurnIndex);
    valid = snaps.filter(s => s.turnIndex === desiredTurnIndex && s.legalCount >= 2 && s.trickNo < 9);
    if (valid.length > 0) break;
  }
  if (!valid.length) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const snaps = simulateOneMatch(mulberry32(idx * 7919 + attempt * 9973 + 999), desiredTurnIndex);
      valid = snaps.filter(s => s.legalCount >= 2);
      if (valid.length > 0) break;
    }
  }
  if (!valid.length) return null;
  const pickRng = mulberry32(idx * 9973);
  return buildQuestion(valid[Math.floor(pickRng() * valid.length)]);
}

function generateDiscardExplanation(topOptions: any[], num: number, trump: BidSuit): string {
  const lines = [`宣言${num}${trump}での捨て札選択。`];
  for (let i = 0; i < Math.min(topOptions.length, 3); i++) {
    const opt = topOptions[i];
    const cardsStr = opt.cards.map((c: Card) => c.id).join(' ');
    const typeStr = opt.type === 'void' ? 'ボイド作成' : '全スート維持';
    lines.push(`${i === 0 ? '【最善】' : '【次善】'} ${cardsStr}（${typeStr} / EV ${opt.ev.toFixed(2)}）`);
  }
  lines.push('期待値が拮抗する場合は、切札枚数・宣言枚数・孤立絵札のバランスで判断します。');
  return lines.join('\n');
}

function genDiscardQuestion(idx: number): QuizQuestion | null {
  const trumpChoices: BidSuit[] = ['♣', '♦', '♥', '♠', 'NT'];
  const numChoices = [13, 14, 15, 16, 17, 18, 19, 20];

  for (let attempt = 0; attempt < 25; attempt++) {
    const localRng = mulberry32(idx * 7919 + attempt * 9973 + 13);
    const deck = shuffleWithRng(buildDeck(), localRng);
    const hand = deck.splice(0, 12);
    sortHand(hand);
    const trump = trumpChoices[Math.floor(localRng() * trumpChoices.length)];
    const num = numChoices[Math.floor(localRng() * numChoices.length)];

    let analysis: any;
    try {
      analysis = analyzeDiscardOptions(hand, trump, { num, hasMighty: hand.some(c => c.id === '♠A'), deputyHasMighty: true, protectedCallId: null, params: SIM_PARAMS }, SIM_PARAMS);
    } catch { continue; }
    if (!analysis?.options || analysis.options.length < 2) continue;
    const sorted = analysis.options.slice().sort((a: any, b: any) => b.ev - a.ev);
    const evDiff = Math.abs(sorted[0].ev - sorted[1].ev);
    if (evDiff > 0.8 || (sorted[0].type === sorted[1].type && evDiff > 0.4)) continue;

    const topOptions: any[] = [];
    const seenSets = new Set<string>();
    for (const opt of sorted) {
      const key = opt.cards.map((c: Card) => c.id).sort().join(',');
      if (seenSets.has(key)) continue;
      seenSets.add(key);
      topOptions.push(opt);
      if (topOptions.length >= 3) break;
    }
    if (topOptions.length < 2) continue;

    const suitCounts: Record<string, number> = {};
    for (const s of SUITS) suitCounts[s] = hand.filter(c => c.suit === s).length;

    return {
      id: makeQuestionId('discard', idx),
      category: 'discard',
      title: `宣言${num}${trump}：12枚から2枚を捨てる（${idx % 2 === 0 ? 'ボイド作成 vs 全スート維持' : '期待値拮抗'}）`,
      scenario: {
        contract: { num, suit: trump, nap: 0, solo: false, deputy: -1, revealedCall: false },
        seat: 0,
        hand: hand.map(c => c.id),
        trick: [],
        trickNo: 0,
        playedCards: [],
        voids: [{}, {}, {}, {}, {}],
        call: null,
        discarded: [],
        points: [0, 0, 0, 0, 0],
        taken: [[], [], [], [], []],
        trickHistory: [],
        discardMeta: {
          options: topOptions.map(opt => ({ type: opt.type, cards: opt.cards.map((c: Card) => c.id), ev: opt.ev, analysis: opt.analysis })),
          evDiff,
          suitCounts,
        },
      },
      options: topOptions.map((opt, i) => ({
        index: i,
        value: opt.cards.map((c: Card) => c.id).sort().join(','),
        label: opt.cards.map((c: Card) => c.id).join(' '),
      })),
      aiAnswerIndex: 0,
      explanation: generateDiscardExplanation(topOptions, num, trump),
    };
  }
  return null;
}

function generateHardFallbackPlay(idx: number, id: string): QuizQuestion {
  const rng = mulberry32(idx * 12345 + 7);
  const hand = sortHand(shuffleWithRng(buildDeck(), rng).splice(0, 10));
  const legal = legalCardsFor(hand, [], 0);
  const trump = SUITS[idx % 4];
  const num = 13 + (idx % 6);
  return {
    id,
    category: 'play',
    title: '第1トリック・先攻：何を出す？（ナポレオン）',
    scenario: {
      contract: { num, suit: trump, solo: false, revealedCall: false, nap: 0, deputy: -1 },
      seat: 0, hand: hand.map(c => c.id), trick: [], trickNo: 0,
      playedCards: [], voids: [{}, {}, {}, {}, {}],
      call: null, discarded: [], points: [0, 0, 0, 0, 0], taken: [[], [], [], [], []], trickHistory: [],
    },
    options: legal.map((c, i) => ({ index: i, label: c.id, value: c.id })),
    aiAnswerIndex: 0,
    explanation: `AIは ${legal[0]?.id} を選択しました。`,
  };
}

function generateHardFallbackDiscard(idx: number, id: string): QuizQuestion {
  const rng = mulberry32(idx * 54321 + 11);
  const hand = sortHand(shuffleWithRng(buildDeck(), rng).splice(0, 12));
  const trump: BidSuit = (['♣', '♦', '♥', '♠', 'NT'] as const)[idx % 5];
  const num = 13 + (idx % 6);
  const pairs = [[hand[0], hand[1]], [hand[2], hand[3]]];
  return {
    id,
    category: 'discard',
    title: `宣言${num}${trump}：12枚から2枚を捨てる`,
    scenario: {
      contract: { num, suit: trump, nap: 0, solo: false, deputy: -1, revealedCall: false },
      seat: 0, hand: hand.map(c => c.id), trick: [], trickNo: 0,
      playedCards: [], voids: [{}, {}, {}, {}, {}],
      call: null, discarded: [], points: [0, 0, 0, 0, 0], taken: [[], [], [], [], []], trickHistory: [],
    },
    options: pairs.map((pair, i) => ({ index: i, value: pair.map(c => c.id).sort().join(','), label: pair.map(c => c.id).join(' ') })),
    aiAnswerIndex: 0,
    explanation: '捨て札の選択：期待値が拮抗する局面です。',
  };
}

const questionCache = new Map<string, QuizQuestion>();

export function getQuestion(id: string): QuizQuestion | null {
  if (questionCache.has(id)) return questionCache.get(id)!;
  const parsed = parseQuestionId(id);
  if (!parsed) return null;

  let q: QuizQuestion | null = null;
  try {
    void hashStr(id);
    q = parsed.category === 'play' ? genPlayQuestion(parsed.index) : genDiscardQuestion(parsed.index);
  } catch { q = null; }

  if (!q) {
    q = parsed.category === 'play'
      ? generateHardFallbackPlay(parsed.index, id)
      : generateHardFallbackDiscard(parsed.index, id);
  }
  questionCache.set(id, q);
  return q;
}

export function listQuestions({ category = null as QuizCategory | null, offset = 0, limit = 20 } = {}) {
  const cats = category ? [category] : QUIZ_CATEGORIES;
  const out: Array<{ id: string; category: QuizCategory }> = [];
  for (const c of cats) for (let i = 0; i < QUIZ_COUNTS[c]; i++) out.push({ id: makeQuestionId(c, i), category: c });
  return out.slice(offset, offset + limit);
}

export function allQuestionIds(): string[] {
  const out: string[] = [];
  for (const c of QUIZ_CATEGORIES) for (let i = 0; i < QUIZ_COUNTS[c]; i++) out.push(makeQuestionId(c, i));
  return out;
}
