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
  isStarterFree?: boolean;
  isTaunt?: boolean;
  isTextlessDance?: boolean;
  category?: 'greeting' | 'banter' | 'strategy';
}

export const STAMP_COOLDOWN_MS = 2200;

export const FREE_STAMP_IDS = ['hello', 'thanks', 'yoroshiku', 'otsukare'] as const;
export type FreeStampId = (typeof FREE_STAMP_IDS)[number];

export const BANKARA_STAMPS: readonly BankaraStamp[] = [
  // 初期無料挨拶スタンプ（4種）
  {
    id: 'hello',
    text: 'こんにちは！',
    seal: '挨',
    effect: 'glow',
    accentHex: '#84d8b4',
    isStarterFree: true,
    isTaunt: false,
    category: 'greeting',
  },
  {
    id: 'thanks',
    text: 'ありがとう！',
    seal: '謝',
    effect: 'sakura',
    accentHex: '#f4a9c0',
    isStarterFree: true,
    isTaunt: false,
    category: 'greeting',
  },
  {
    id: 'yoroshiku',
    text: 'よろしく！',
    seal: '宜',
    effect: 'goldburst',
    accentHex: '#ffd978',
    isStarterFree: true,
    isTaunt: false,
    category: 'greeting',
  },
  {
    id: 'otsukare',
    text: 'おつかれさま！',
    seal: '労',
    effect: 'steam',
    accentHex: '#a5d4ff',
    isStarterFree: true,
    isTaunt: false,
    category: 'greeting',
  },
  // 現行8種（ガチャ限定排出）
  {
    id: 'nishuu',
    text: '2周ゥッッー！！',
    seal: '二',
    effect: 'lightning',
    accentHex: '#ff9b6a',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'kabutta',
    text: '被った！',
    seal: '被',
    effect: 'steam',
    accentHex: '#9ec5ff',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'yoromeki',
    text: 'よろめいた！',
    seal: '崩',
    effect: 'banner',
    accentHex: '#f3b7d2',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'kiretemasu',
    text: '切れてます！',
    seal: '切',
    effect: 'glow',
    accentHex: '#6be6a8',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'make',
    text: '負け！',
    seal: '負',
    effect: 'sakura',
    accentHex: '#e1bc70',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'narazenbu',
    text: 'なら全部やん',
    seal: '全',
    effect: 'shockwave',
    accentHex: '#ff8e7a',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'omaedare',
    text: 'お前誰？',
    seal: '誰',
    effect: 'tremor',
    accentHex: '#f4d78e',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'kakkoii',
    text: 'かっこいい',
    seal: '粋',
    effect: 'goldburst',
    accentHex: '#ffd978',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  // v8追加13種（ガチャ限定排出）
  {
    id: 'issouzenbu',
    text: 'いっそ全部やな',
    seal: '決',
    effect: 'shockwave',
    accentHex: '#ff8a6b',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'seijshimei',
    text: '正J指名の法則',
    seal: '法',
    effect: 'banner',
    accentHex: '#8bb8ff',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'oorasu',
    text: 'オーラス',
    seal: '終',
    effect: 'lightning',
    accentHex: '#ff9472',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'rasumaefo',
    text: 'ラス前フォーメーション',
    seal: '陣',
    effect: 'tremor',
    accentHex: '#7ad8c5',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'kirameki',
    text: 'きらめき！',
    seal: '輝',
    effect: 'goldburst',
    accentHex: '#ffe066',
    isStarterFree: false,
    isTaunt: true,
    category: 'banter',
  },
  {
    id: 'makkunapo',
    text: 'マックナポや',
    seal: '祝',
    effect: 'goldburst',
    accentHex: '#ffb95c',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'semezeme',
    text: '攻め攻めファイア🔥',
    seal: '炎',
    effect: 'lightning',
    accentHex: '#ff6f52',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'isshuukitai',
    text: '一周期待',
    seal: '待',
    effect: 'glow',
    accentHex: '#93e1d8',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'yuushuu',
    text: '優秀〜',
    seal: '優',
    effect: 'sakura',
    accentHex: '#b4e79c',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'supernotora',
    text: 'スーパーノートラタイム',
    seal: '無',
    effect: 'goldburst',
    accentHex: '#ffe38f',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'tsukeroya',
    text: 'つけろや',
    seal: '怒',
    effect: 'tremor',
    accentHex: '#ff7b7b',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'fukukanhanmei',
    text: '副官判明！',
    seal: '副',
    effect: 'banner',
    accentHex: '#f6b365',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'atoichimai',
    text: 'あと一枚！',
    seal: '一',
    effect: 'shockwave',
    accentHex: '#ffa87d',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  // バンカラ応援団スタンプ11種（ガチャ限定・ウルトラレア・差分v1..v5対象外）
  {
    id: 'bankara_osu',
    text: '押忍！',
    seal: '押',
    effect: 'shockwave',
    accentHex: '#2e8b57',
    isStarterFree: false,
    isTaunt: false,
    category: 'greeting',
  },
  {
    id: 'bankara_gocchuan',
    text: 'ごっつあんです！',
    seal: '謝',
    effect: 'goldburst',
    accentHex: '#4b83d1',
    isStarterFree: false,
    isTaunt: false,
    category: 'greeting',
  },
  {
    id: 'bankara_bankara',
    text: 'バンカラ！',
    seal: '粋',
    effect: 'banner',
    accentHex: '#c84b59',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'bankara_shonin',
    text: '承認',
    seal: '承',
    effect: 'glow',
    accentHex: '#43b87e',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
  {
    id: 'bankara_fushonin',
    text: '不承認',
    seal: '否',
    effect: 'tremor',
    accentHex: '#d96957',
    isStarterFree: false,
    isTaunt: false,
    category: 'banter',
  },
  {
    id: 'bankara_mai_1',
    text: '応援の舞1',
    seal: '舞',
    effect: 'banner',
    accentHex: '#d45a68',
    isStarterFree: false,
    isTaunt: false,
    isTextlessDance: true,
    category: 'banter',
  },
  {
    id: 'bankara_mai_2',
    text: '応援の舞2',
    seal: '舞',
    effect: 'shockwave',
    accentHex: '#e2a357',
    isStarterFree: false,
    isTaunt: false,
    isTextlessDance: true,
    category: 'banter',
  },
  {
    id: 'bankara_mai_3',
    text: '応援の舞3',
    seal: '舞',
    effect: 'sakura',
    accentHex: '#e57b88',
    isStarterFree: false,
    isTaunt: false,
    isTextlessDance: true,
    category: 'banter',
  },
  {
    id: 'bankara_mai_4',
    text: '応援の舞4',
    seal: '舞',
    effect: 'lightning',
    accentHex: '#f0b857',
    isStarterFree: false,
    isTaunt: false,
    isTextlessDance: true,
    category: 'banter',
  },
  {
    id: 'bankara_mai_5',
    text: '応援の舞5',
    seal: '舞',
    effect: 'goldburst',
    accentHex: '#d4af5e',
    isStarterFree: false,
    isTaunt: false,
    isTextlessDance: true,
    category: 'banter',
  },
  {
    id: 'bankara_hissho',
    text: '必勝！',
    seal: '勝',
    effect: 'goldburst',
    accentHex: '#e05347',
    isStarterFree: false,
    isTaunt: false,
    category: 'strategy',
  },
];

export const QUICK_STAMPS: readonly string[] = BANKARA_STAMPS.map(s => s.text);

const STAMP_VARIANT_ID_RE = /^([a-z0-9_]+)__v([1-5])$/;

export function parseStampVariantId(rawId: unknown): { baseId: string; variantIndex: number | null } | null {
  if (typeof rawId !== 'string' || !rawId) return null;
  const direct = BANKARA_STAMPS.find(s => s.id === rawId);
  if (direct) return { baseId: direct.id, variantIndex: null };
  const match = rawId.match(STAMP_VARIANT_ID_RE);
  if (!match) return null;
  const baseId = match[1];
  const variantIndex = Number(match[2]);
  if (!BANKARA_STAMPS.some(s => s.id === baseId && !s.id.startsWith('bankara_'))) return null;
  return { baseId, variantIndex };
}

export function findBankaraStamp(idOrText: unknown): BankaraStamp | null {
  if (typeof idOrText !== 'string' || !idOrText) return null;
  const direct = BANKARA_STAMPS.find(s => s.id === idOrText || s.text === idOrText);
  if (direct) return direct;
  const variant = parseStampVariantId(idOrText);
  if (variant && variant.variantIndex !== null) {
    const base = BANKARA_STAMPS.find(s => s.id === variant.baseId);
    if (base) {
      return {
        ...base,
        id: idOrText,
      };
    }
  }
  return null;
}

export function isValidQuickStamp(text: unknown): text is string {
  return findBankaraStamp(text) !== null;
}

export type RoleCardVisualKind = 'mighty' | 'seij' | 'uraj';

/**
 * Classifies whether a card is one of the 3 canonical special role cards for cosmetic visual effects:
 * - Mighty: ♠A (always, including NT)
 * - 正J (Seij): J of trump suit (when trumpSuit is not NT)
 * - 裏J (Uraj): J of same-color suit (when trumpSuit is not NT)
 * Strictly excludes ♥Q, same-2, and non-trump/non-same-color Jacks.
 */
export function getCanonicalRoleCardKind(
  card: { suit?: string; rank?: string } | null | undefined,
  trumpSuit: string | null | undefined,
): RoleCardVisualKind | null {
  if (!card || !card.suit || !card.rank) return null;
  if (card.suit === '♠' && card.rank === 'A') return 'mighty';
  if (card.rank !== 'J') return null;
  if (!trumpSuit || trumpSuit === 'NT') return null;
  if (card.suit === trumpSuit) return 'seij';
  const sameColorPartner: Record<string, string> = {
    '♠': '♣',
    '♣': '♠',
    '♥': '♦',
    '♦': '♥',
  };
  if (sameColorPartner[trumpSuit] === card.suit) return 'uraj';
  return null;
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
