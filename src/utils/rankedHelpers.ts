import type { Card, Rank, Suit } from '../game/constants.ts';

export function formatQueueDuration(elapsedSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export type BankaraStampEffect =
  | 'shockwave'
  | 'banner'
  | 'lightning'
  | 'goldburst'
  | 'steam'
  | 'tremor'
  | 'glow'
  | 'sakura';

export interface BankaraStamp {
  id: string;
  text: string;
  seal: string;
  effect: BankaraStampEffect;
  accentHex: string;
}

export const STAMP_COOLDOWN_MS = 2200;

export const BANKARA_STAMPS: readonly BankaraStamp[] = [
  {
    id: 'yoroshiku',
    text: 'お願いします！',
    seal: '礼',
    effect: 'shockwave',
    accentHex: '#e1bc70',
  },
  {
    id: 'nice',
    text: 'ナイス！',
    seal: '好',
    effect: 'banner',
    accentHex: '#6be6a8',
  },
  {
    id: 'ikuzo',
    text: '勝負！',
    seal: '勝',
    effect: 'lightning',
    accentHex: '#f4d78e',
  },
  {
    id: 'sugoi',
    text: 'すごい！',
    seal: '凄',
    effect: 'goldburst',
    accentHex: '#ffd978',
  },
  {
    id: 'thinking',
    text: '考え中…',
    seal: '考',
    effect: 'steam',
    accentHex: '#9ec5ff',
  },
  {
    id: 'yarareta',
    text: 'やられた！',
    seal: '痛',
    effect: 'tremor',
    accentHex: '#ff8e7a',
  },
  {
    id: 'arigato',
    text: 'ありがとう！',
    seal: '謝',
    effect: 'glow',
    accentHex: '#f6c978',
  },
  {
    id: 'otsukare',
    text: 'お疲れさまでした',
    seal: '終',
    effect: 'sakura',
    accentHex: '#f3b7d2',
  },
  {
    id: 'nishuu',
    text: '2周ゥッッー！！',
    seal: '二',
    effect: 'lightning',
    accentHex: '#ff9b6a',
  },
];

export const QUICK_STAMPS: readonly string[] = BANKARA_STAMPS.map(s => s.text);

export function findBankaraStamp(idOrText: unknown): BankaraStamp | null {
  if (typeof idOrText !== 'string' || !idOrText) return null;
  return BANKARA_STAMPS.find(s => s.id === idOrText || s.text === idOrText) || null;
}

export function isValidQuickStamp(text: unknown): text is string {
  return findBankaraStamp(text) !== null;
}

export type FaceCardStatus = 'played' | 'kitty' | 'hand' | 'unseen';

export interface TrackedFaceCard {
  id: string;
  suit: Suit;
  rank: Rank;
  status: FaceCardStatus;
}

export interface PublicFaceTrackerSummary {
  bySuit: Record<Suit, TrackedFaceCard[]>;
  playedCount: number;
  kittyCount: number;
  handCount: number;
  unseenCount: number;
}

const TRACKED_SUITS: Suit[] = ['♠', '♥', '♦', '♣'];
const TRACKED_FACE_RANKS: Rank[] = ['A', 'K', 'Q', 'J', '10'];

/**
 * Computes strictly public + own-hand visibility of all 20 face cards (A, K, Q, J, 10).
 * Never inspects opponent hands or unrevealed kitty cards.
 */
export function computePublicFaceTracker(input: {
  playedCards?: Array<{ id?: string; suit?: Suit; rank?: Rank }>;
  trick?: Array<{ card?: { id?: string; suit?: Suit; rank?: Rank } }>;
  revealedKitty?: Array<{ id?: string; suit?: Suit; rank?: Rank }>;
  takenFaceCardsByPlayers?: Array<Array<{ id?: string; suit?: Suit; rank?: Rank }>>;
  myHand?: Array<Card | { id?: string; suit?: Suit; rank?: Rank }>;
}): PublicFaceTrackerSummary {
  const playedIds = new Set<string>();
  const kittyIds = new Set<string>();
  const handIds = new Set<string>();

  const toId = (c?: { id?: string; suit?: Suit; rank?: Rank }): string | null => {
    if (!c) return null;
    if (c.id) return c.id;
    if (c.suit && c.rank) return `${c.suit}${c.rank}`;
    return null;
  };

  for (const c of input.playedCards || []) {
    const id = toId(c);
    if (id) playedIds.add(id);
  }
  for (const entry of input.trick || []) {
    const id = toId(entry?.card);
    if (id) playedIds.add(id);
  }
  for (const list of input.takenFaceCardsByPlayers || []) {
    for (const c of list || []) {
      const id = toId(c);
      if (id) playedIds.add(id);
    }
  }
  for (const c of input.revealedKitty || []) {
    const id = toId(c);
    if (id) kittyIds.add(id);
  }
  for (const c of input.myHand || []) {
    const id = toId(c);
    if (id) handIds.add(id);
  }

  const bySuit: Record<Suit, TrackedFaceCard[]> = {
    '♠': [],
    '♥': [],
    '♦': [],
    '♣': [],
  };

  let playedCount = 0;
  let kittyCount = 0;
  let handCount = 0;
  let unseenCount = 0;

  for (const suit of TRACKED_SUITS) {
    for (const rank of TRACKED_FACE_RANKS) {
      const id = `${suit}${rank}`;
      let status: FaceCardStatus = 'unseen';
      if (playedIds.has(id)) {
        status = 'played';
        playedCount++;
      } else if (kittyIds.has(id)) {
        status = 'kitty';
        kittyCount++;
      } else if (handIds.has(id)) {
        status = 'hand';
        handCount++;
      } else {
        unseenCount++;
      }
      bySuit[suit].push({ id, suit, rank, status });
    }
  }

  return {
    bySuit,
    playedCount,
    kittyCount,
    handCount,
    unseenCount,
  };
}
