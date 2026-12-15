import { BANKARA_STAMPS, FREE_STAMP_IDS, type BankaraStamp } from './rankedHelpers.ts';

export const RANKED_FIRST_POINTS = 300;
export const RANKED_SECOND_POINTS = 200;
export const RANKED_THIRD_POINTS = 100;
export const COM_WIN_POINTS = 100;
export const FRIEND_WIN_POINTS = 100;

export const GACHA_PULL_COST = 100;
export const STAMP_LOADOUT_MAX = 4;
export const GACHA_TOTAL_ITEMS = 362;

export type GachaRarity = 'normal' | 'rare' | 'jackpot' | 'ultra_rare';

export type GachaCategory =
  | 'stamp'
  | 'stamp_variant'
  | 'card_surface'
  | 'card_back'
  | 'victory_motion'
  | 'bid_cutin'
  | 'deputy_reveal'
  | 'role_card';

export type CosmeticSlot =
  | 'card_surface'
  | 'card_back'
  | 'victory_motion'
  | 'bid_cutin'
  | 'deputy_reveal'
  | 'role_card';

export const GACHA_RARITY_LABELS: Record<GachaRarity, string> = {
  normal: '通常',
  rare: 'レア',
  jackpot: '大当たり',
  ultra_rare: 'ウルトラレア',
};

export const GACHA_RARITY_BASE_WEIGHTS: Record<GachaRarity, number> = {
  normal: 70,
  rare: 24,
  jackpot: 5,
  ultra_rare: 1,
};

export const GACHA_CATEGORY_LABELS: Record<GachaCategory, string> = {
  stamp: 'イラストスタンプ',
  stamp_variant: 'イラストスタンプ差分',
  card_surface: 'トランプ絵柄（表面）',
  card_back: 'カード裏面',
  victory_motion: '20宣言勝利モーション',
  bid_cutin: '17+宣言カットイン',
  deputy_reveal: '副官判明演出',
  role_card: 'マイティ・役J演出',
};

export interface GachaCatalogItem {
  id: string;
  category: GachaCategory;
  rarity: GachaRarity;
  name: string;
  description: string;
  accentHex: string;
  secondaryHex: string;
  // Category-specific deterministic styling/artwork metadata
  baseStampId?: string;
  variantIndex?: number; // 1..5 for stamp_variant
  patternKind?: string;
  artKey?: string;
  motionKind?: string;
}

export interface ShopStampEntry {
  stamp: BankaraStamp;
  isStarterFree: boolean;
  gachaOnly: boolean;
}

const FREE_STAMP_SET = new Set<string>(FREE_STAMP_IDS);

export const SHOP_STAMPS: readonly ShopStampEntry[] = BANKARA_STAMPS.map(stamp => {
  const isStarterFree = FREE_STAMP_SET.has(stamp.id);
  return {
    stamp,
    isStarterFree,
    gachaOnly: !isStarterFree,
  };
});

export const GACHA_ONLY_STAMP_IDS: readonly string[] = SHOP_STAMPS.filter(s => s.gachaOnly).map(s => s.stamp.id);

export function getShopStampEntry(stampId: string): ShopStampEntry | null {
  return SHOP_STAMPS.find(entry => entry.stamp.id === stampId) ?? null;
}

// ---------------------------------------------------------------------------
// 362-item deterministic Gacha Catalog (ALL non-starter items are gacha-only)
// Exact distribution:
//   stamp         :  32 (13 normal /  6 rare /  2 jackpot / 11 ultra_rare)
//   stamp_variant : 125 (75 normal / 38 rare / 12 jackpot /  0 ultra_rare)
//   card_surface  :  40 (24 normal / 12 rare /  4 jackpot /  0 ultra_rare)
//   card_back     :  40 (24 normal / 12 rare /  4 jackpot /  0 ultra_rare)
//   victory_motion:  35 (18 normal /  9 rare /  3 jackpot /  5 ultra_rare)
//   bid_cutin     :  35 (18 normal /  9 rare /  3 jackpot /  5 ultra_rare)
//   deputy_reveal :  30 (15 normal /  7 rare /  3 jackpot /  5 ultra_rare)
//   role_card     :  25 (12 normal /  6 rare /  2 jackpot /  5 ultra_rare)
//   TOTAL         : 362 (199 normal / 99 rare / 33 jackpot / 31 ultra_rare)
// ---------------------------------------------------------------------------

function buildBaseStamps(): GachaCatalogItem[] {
  const nonStarter = BANKARA_STAMPS.filter(s => !FREE_STAMP_SET.has(s.id));
  const legacyNonStarter = nonStarter.filter(s => !s.id.startsWith('bankara_'));
  const bankaraNew = nonStarter.filter(s => s.id.startsWith('bankara_'));
  const legacyItems: GachaCatalogItem[] = legacyNonStarter.map((stamp, idx) => {
    const rarity: GachaRarity = idx < 13 ? 'normal' : idx < 19 ? 'rare' : 'jackpot';
    return {
      id: stamp.id,
      category: 'stamp',
      rarity,
      name: `スタンプ「${stamp.text}」`,
      description: '対局で使えるイラストスタンプ本体（ガチャ限定排出）',
      accentHex: stamp.accentHex,
      secondaryHex: '#f6efe4',
      baseStampId: stamp.id,
    };
  });
  const bankaraItems: GachaCatalogItem[] = bankaraNew.map(stamp => ({
    id: stamp.id,
    category: 'stamp',
    rarity: 'ultra_rare',
    name: `スタンプ「${stamp.text}」`,
    description: stamp.isTextlessDance
      ? '応援団の無言演舞スタンプ（ガチャ限定・ウルトラレア）'
      : 'バンカラ応援団スタンプ（ガチャ限定・ウルトラレア）',
    accentHex: stamp.accentHex,
    secondaryHex: '#f6efe4',
    baseStampId: stamp.id,
  }));
  return [...legacyItems, ...bankaraItems];
}

const STAMP_VARIANT_PROFILES: readonly {
  v: 1 | 2 | 3 | 4 | 5;
  title: string;
  desc: string;
  patternKind: string;
  accent: string;
  secondary: string;
}[] = [
  {
    v: 1,
    title: '白枠',
    desc: '白い丸枠のスタンプ',
    patternKind: 'porcelain',
    accent: '#e85d50',
    secondary: '#f6efe4',
  },
  {
    v: 2,
    title: '青枠',
    desc: '青い点線枠のスタンプ',
    patternKind: 'postage',
    accent: '#4ea3c8',
    secondary: '#e9f2f7',
  },
  {
    v: 3,
    title: '桜枠',
    desc: '淡い桃色と桜模様の枠',
    patternKind: 'sakura',
    accent: '#e6789c',
    secondary: '#fdecf2',
  },
  {
    v: 4,
    title: '緑金枠',
    desc: '深緑と細い金線の枠',
    patternKind: 'emerald_foil',
    accent: '#48b884',
    secondary: '#ffd978',
  },
  {
    v: 5,
    title: '虹色枠',
    desc: '淡い虹色の縁取り',
    patternKind: 'imperial_holo',
    accent: '#ffd257',
    secondary: '#ff6f61',
  },
];

function buildStampVariants(): GachaCatalogItem[] {
  const items: GachaCatalogItem[] = [];
  // 25 legacy stamps × 5 variants = 125 (11 bankara stamps have no __v1..5 variants)
  // normal = 75 (v1, v2, v3 for all 25)
  // rare   = 38 (v4 for all 25 [25] + v5 for first 13 [13])
  // jackpot = 12 (v5 for last 12)
  BANKARA_STAMPS.filter(s => !s.id.startsWith('bankara_')).forEach((stamp, stampIdx) => {
    STAMP_VARIANT_PROFILES.forEach(profile => {
      let rarity: GachaRarity;
      if (profile.v <= 3) {
        rarity = 'normal';
      } else if (profile.v === 4 || stampIdx < 13) {
        rarity = 'rare';
      } else {
        rarity = 'jackpot';
      }
      items.push({
        id: `${stamp.id}__v${profile.v}`,
        category: 'stamp_variant',
        rarity,
        name: `「${stamp.text}」${profile.title}`,
        description: profile.desc,
        accentHex: profile.v === 5 ? stamp.accentHex : profile.accent,
        secondaryHex: profile.secondary,
        baseStampId: stamp.id,
        variantIndex: profile.v,
        patternKind: profile.patternKind,
      });
    });
  });
  return items;
}

interface MotifPreset {
  namePrefix: string;
  desc: string;
  accentHex: string;
  secondaryHex: string;
  patternKind: string;
  artKey?: string;
}

const SURFACE_PALETTES: readonly MotifPreset[] = [
  { namePrefix: '生成り', desc: '落ち着いた生成り色の札面', accentHex: '#f6efe0', secondaryHex: '#8d6e47', patternKind: 'washi' },
  { namePrefix: '象牙', desc: '明るい象牙色の札面', accentHex: '#f8f2e4', secondaryHex: '#5c4b3b', patternKind: 'ivory' },
  { namePrefix: '水色線', desc: '水色の細線を入れた札面', accentHex: '#f0f5fa', secondaryHex: '#2f5378', patternKind: 'indigo_rim' },
  { namePrefix: '薄桜', desc: '淡い桃色の札面', accentHex: '#fdf1f3', secondaryHex: '#9d435a', patternKind: 'silk_rose' },
  { namePrefix: '若草', desc: '薄い緑の差し色入り札面', accentHex: '#f1f7f0', secondaryHex: '#3c6e4e', patternKind: 'meadow' },
  { namePrefix: '淡い茶', desc: '淡い茶色の縁取り札面', accentHex: '#f7edd9', secondaryHex: '#9c6221', patternKind: 'amber_folio' },
  { namePrefix: '薄灰', desc: '薄い灰色の直線縁札面', accentHex: '#f2f3f5', secondaryHex: '#485260', patternKind: 'deco_silver' },
  { namePrefix: '浅緑', desc: '浅い緑色の飾り付き札面', accentHex: '#eef6f3', secondaryHex: '#1f6f5b', patternKind: 'jade_scroll' },
  { namePrefix: '淡黄', desc: '淡い黄色の縁取り札面', accentHex: '#fbf5e6', secondaryHex: '#b88625', patternKind: 'crest_gold' },
  { namePrefix: '薄紅花', desc: '淡い紅色の花模様入り札面', accentHex: '#fcf2f0', secondaryHex: '#9e2b2b', patternKind: 'crest_floral', artKey: 'crest_floral' },
];

function buildSequentialItems(
  prefix: string,
  category: Exclude<GachaCategory, 'stamp' | 'stamp_variant'>,
  rarityPlan: { normal: number; rare: number; jackpot: number },
  presets: readonly MotifPreset[],
  variants: readonly { label: string; descSuffix: string; motionKind: string }[],
): GachaCatalogItem[] {
  const total = rarityPlan.normal + rarityPlan.rare + rarityPlan.jackpot;
  const items: GachaCatalogItem[] = [];
  for (let i = 0; i < total; i++) {
    let rarity: GachaRarity;
    if (i < rarityPlan.normal) rarity = 'normal';
    else if (i < rarityPlan.normal + rarityPlan.rare) rarity = 'rare';
    else rarity = 'jackpot';

    const preset = presets[i % presets.length];
    const variant = variants[Math.floor(i / presets.length) % variants.length];
    const num = String(i + 1).padStart(2, '0');
    items.push({
      id: `${prefix}_${num}`,
      category,
      rarity,
      name: `${preset.namePrefix}（${variant.label}）`,
      description: `${preset.desc}・${variant.descSuffix}`,
      accentHex: preset.accentHex,
      secondaryHex: preset.secondaryHex,
      patternKind: `${preset.patternKind}_${variant.motionKind}`,
      artKey: preset.artKey,
      motionKind: variant.motionKind,
    });
  }
  return items;
}

const SURFACE_VARIANTS = [
  { label: '一重枠', descSuffix: '細い一重枠', motionKind: 'plain' },
  { label: '二重枠', descSuffix: '細い二重枠', motionKind: 'double' },
  { label: '角飾り', descSuffix: '四隅の小さな飾り', motionKind: 'corner' },
  { label: '淡透かし', descSuffix: '中央の淡い透かし', motionKind: 'watermark' },
] as const;

const BACK_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '紺と方位', desc: '紺色地に細い金の模様', accentHex: '#10213b', secondaryHex: '#d4af5e', patternKind: 'compass', artKey: 'card_art_1' },
  { namePrefix: '朱と菊', desc: '朱色地に菊の模様', accentHex: '#7a1216', secondaryHex: '#e6c068', patternKind: 'chrysanthemum', artKey: 'card_art_2' },
  { namePrefix: '青緑と銀杏', desc: '青緑地に銀杏の模様', accentHex: '#135443', secondaryHex: '#dec48a', patternKind: 'ginkgo', artKey: 'card_art_3' },
  { namePrefix: '紫と桜', desc: '紫色地に桜の模様', accentHex: '#4f2438', secondaryHex: '#dfa3b2', patternKind: 'sakura', artKey: 'card_art_4' },
  { namePrefix: '白と葉', desc: '白地に金色の葉模様', accentHex: '#ede3d1', secondaryHex: '#a88132', patternKind: 'marble', artKey: 'card_art_5' },
  { namePrefix: '黒と波', desc: '黒地に銀色の波模様', accentHex: '#121417', secondaryHex: '#b8c3cf', patternKind: 'moonwave', artKey: 'card_art_6' },
  { namePrefix: '茶と菱', desc: '茶色地に金線の菱模様', accentHex: '#593010', secondaryHex: '#f0c766', patternKind: 'kintsugi', artKey: 'card_art_7' },
  { namePrefix: '水色と格子', desc: '水色地の格子模様', accentHex: '#8ba8c4', secondaryHex: '#eaf2fa', patternKind: 'crystal', artKey: 'card_art_8' },
  { namePrefix: '藍と矢絣', desc: '藍色地の矢絣模様', accentHex: '#1b3556', secondaryHex: '#9ac1e6', patternKind: 'yagasuri' },
  { namePrefix: '茜と唐草', desc: '茜色地の唐草模様', accentHex: '#6c2420', secondaryHex: '#f0b26c', patternKind: 'karakusa' },
];

const BACK_VARIANTS = [
  { label: '無地枠', descSuffix: '落ち着いた縁取り', motionKind: 'classic' },
  { label: '格子', descSuffix: '細かい格子地紋', motionKind: 'lattice' },
  { label: '金縁', descSuffix: '細い金色の縁', motionKind: 'gilded' },
  { label: '淡光沢', descSuffix: '控えめな光沢付き', motionKind: 'prismatic' },
] as const;

const VICTORY_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '赤い丸枠', desc: '赤地に細い金の枠', accentHex: '#ffd257', secondaryHex: '#9b1c26', patternKind: 'sunburst' },
  { namePrefix: '青い細枠', desc: '紺地に水色の枠', accentHex: '#67b7ff', secondaryHex: '#192964', patternKind: 'thunder' },
  { namePrefix: '緑の淡光', desc: '深緑地に緑色の枠', accentHex: '#69e2a4', secondaryHex: '#124a38', patternKind: 'eclipse' },
  { namePrefix: '橙の輪', desc: '暗赤地に橙色の枠', accentHex: '#ff8a5c', secondaryHex: '#3b0b08', patternKind: 'shockring' },
  { namePrefix: '金と桃色', desc: '桃色地に金色の枠', accentHex: '#f7c95c', secondaryHex: '#6b293b', patternKind: 'confetti' },
  { namePrefix: '藍と銀', desc: '藍地に銀色の枠', accentHex: '#dce6f2', secondaryHex: '#1a2342', patternKind: 'meteor' },
];

const VICTORY_VARIANTS = [
  { label: '単線', descSuffix: '細い一重線', motionKind: 'light' },
  { label: '二重', descSuffix: '細い二重線', motionKind: 'bloom' },
  { label: '淡影', descSuffix: '淡い影付き', motionKind: 'grand' },
  { label: '点枠', descSuffix: '小さな点飾り', motionKind: 'gala' },
  { label: '細光', descSuffix: '控えめな縁光', motionKind: 'zenith' },
] as const;

const CUTIN_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '青い細帯', desc: '青い細帯のカットイン', accentHex: '#70b8ff', secondaryHex: '#0f2042', patternKind: 'lightning' },
  { namePrefix: '朱の細帯', desc: '朱色の細帯のカットイン', accentHex: '#ff7b54', secondaryHex: '#2f0a06', patternKind: 'crimson_slash' },
  { namePrefix: '緑の細帯', desc: '緑色の細帯のカットイン', accentHex: '#5ce0a8', secondaryHex: '#0e3326', patternKind: 'wind_blade' },
  { namePrefix: '赤金の細帯', desc: '赤地に金線のカットイン', accentHex: '#ffd569', secondaryHex: '#63121c', patternKind: 'royal_decree' },
  { namePrefix: '銀の細帯', desc: '灰銀色の細帯のカットイン', accentHex: '#dce6f2', secondaryHex: '#2c3849', patternKind: 'silver_streak' },
  { namePrefix: '紫の細帯', desc: '淡い紫色の細帯のカットイン', accentHex: '#cf8aff', secondaryHex: '#2a1640', patternKind: 'violet_aura' },
];

const CUTIN_VARIANTS = [
  { label: '横帯', descSuffix: '横長の帯表示', motionKind: 'ribbon' },
  { label: '細枠', descSuffix: '細い枠線表示', motionKind: 'diagonal' },
  { label: '二本線', descSuffix: '上下二本の細線', motionKind: 'twin' },
  { label: '角丸', descSuffix: '角丸の帯表示', motionKind: 'seal_burst' },
  { label: '淡光', descSuffix: '淡い縁光付き', motionKind: 'halo' },
] as const;

const DEPUTY_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '桃色の花', desc: '淡い桃色の表示', accentHex: '#ff8ea3', secondaryHex: '#6e1928', patternKind: 'floral_bloom', artKey: 'crest_floral' },
  { namePrefix: '金色の印', desc: '淡い金色の表示', accentHex: '#ffd86b', secondaryHex: '#182848', patternKind: 'gold_mark' },
  { namePrefix: '水色の印', desc: '淡い水色の表示', accentHex: '#9ed2ff', secondaryHex: '#152538', patternKind: 'moon_spot' },
  { namePrefix: '若緑の葉', desc: '淡い緑色の表示', accentHex: '#6ce6af', secondaryHex: '#17382b', patternKind: 'jade_petal' },
  { namePrefix: '橙の印', desc: '淡い橙色の表示', accentHex: '#ff7d57', secondaryHex: '#3c120d', patternKind: 'scarlet_seal' },
];

const DEPUTY_VARIANTS = [
  { label: '灯', descSuffix: '小さな点灯光', motionKind: 'glow' },
  { label: '丸', descSuffix: '小さな丸枠', motionKind: 'stamp' },
  { label: '波', descSuffix: '控えめな波紋', motionKind: 'ripple' },
  { label: '花', descSuffix: '小さな花飾り', motionKind: 'petal' },
  { label: '縁', descSuffix: '細い縁取り', motionKind: 'crest' },
] as const;

const ROLE_CARD_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '黄の光', desc: '札周囲の淡い黄色の光', accentHex: '#ffe078', secondaryHex: '#1e2738', patternKind: 'yellow_glow' },
  { namePrefix: '橙の光', desc: '札周囲の淡い橙色の光', accentHex: '#ff8a66', secondaryHex: '#3a0b08', patternKind: 'orange_glow' },
  { namePrefix: '緑の光', desc: '札周囲の淡い緑色の光', accentHex: '#6ef0b4', secondaryHex: '#103b2c', patternKind: 'green_glow' },
  { namePrefix: '青の光', desc: '札周囲の淡い青色の光', accentHex: '#84c5ff', secondaryHex: '#162844', patternKind: 'blue_glow' },
];

const ROLE_CARD_VARIANTS = [
  { label: '細縁', descSuffix: '細い光縁', motionKind: 'spark' },
  { label: '丸輪', descSuffix: '小さな光輪', motionKind: 'pulse' },
  { label: '十字', descSuffix: '角の小さな印', motionKind: 'cross' },
  { label: '二重', descSuffix: '細い二重輪', motionKind: 'arc' },
  { label: '点光', descSuffix: '控えめな光点', motionKind: 'nova' },
] as const;

const BANKARA_ULTRA_EFFECTS: readonly GachaCatalogItem[] = [
  // victory_motion +5 (vm_31..vm_35)
  { id: 'vm_31', category: 'victory_motion', rarity: 'ultra_rare', name: '応援団の大団旗', description: '大団旗の応援団モチーフで20宣言勝利を祝う演出', accentHex: '#e2bc63', secondaryHex: '#240b10', patternKind: 'bankara_flag', artKey: 'effect_vm_bankara_1', motionKind: 'bankara' },
  { id: 'vm_32', category: 'victory_motion', rarity: 'ultra_rare', name: '応援団の大太鼓', description: '和太鼓の応援団モチーフで20宣言勝利を祝う演出', accentHex: '#e2bc63', secondaryHex: '#2a160c', patternKind: 'bankara_taiko', artKey: 'effect_vm_bankara_2', motionKind: 'bankara' },
  { id: 'vm_33', category: 'victory_motion', rarity: 'ultra_rare', name: '応援団の金扇子', description: '金扇子の応援団モチーフで20宣言勝利を祝う演出', accentHex: '#e2bc63', secondaryHex: '#2a1218', patternKind: 'bankara_fans', artKey: 'effect_vm_bankara_3', motionKind: 'bankara' },
  { id: 'vm_34', category: 'victory_motion', rarity: 'ultra_rare', name: '応援団の三三七拍子', description: '手拍子の応援団モチーフで20宣言勝利を祝う演出', accentHex: '#e2bc63', secondaryHex: '#0d2a20', patternKind: 'bankara_clap', artKey: 'effect_vm_bankara_4', motionKind: 'bankara' },
  { id: 'vm_35', category: 'victory_motion', rarity: 'ultra_rare', name: '応援団の帽子掲げ', description: '学生帽の応援団モチーフで20宣言勝利を祝う演出', accentHex: '#e2bc63', secondaryHex: '#131926', patternKind: 'bankara_cap', artKey: 'effect_vm_bankara_5', motionKind: 'bankara' },
  // bid_cutin +5 (bc_31..bc_35)
  { id: 'bc_31', category: 'bid_cutin', rarity: 'ultra_rare', name: '応援団の手旗合図', description: '手旗を振る応援団モチーフの17+宣言カットイン', accentHex: '#e2bc63', secondaryHex: '#112238', patternKind: 'bankara_signal', artKey: 'effect_bc_bankara_1', motionKind: 'bankara' },
  { id: 'bc_32', category: 'bid_cutin', rarity: 'ultra_rare', name: '応援団のメガホン', description: 'メガホンを構える応援団モチーフの17+宣言カットイン', accentHex: '#e2bc63', secondaryHex: '#2b0f14', patternKind: 'bankara_megaphone', artKey: 'effect_bc_bankara_2', motionKind: 'bankara' },
  { id: 'bc_33', category: 'bid_cutin', rarity: 'ultra_rare', name: '応援団の締め太鼓', description: '締め太鼓の応援団モチーフの17+宣言カットイン', accentHex: '#e2bc63', secondaryHex: '#231610', patternKind: 'bankara_shime', artKey: 'effect_bc_bankara_3', motionKind: 'bankara' },
  { id: 'bc_34', category: 'bid_cutin', rarity: 'ultra_rare', name: '応援団の白い鉢巻', description: '白鉢巻の応援団モチーフの17+宣言カットイン', accentHex: '#e2bc63', secondaryHex: '#0f2622', patternKind: 'bankara_hachimaki', artKey: 'effect_bc_bankara_4', motionKind: 'bankara' },
  { id: 'bc_35', category: 'bid_cutin', rarity: 'ultra_rare', name: '応援団の大団扇', description: '大団扇の応援団モチーフの17+宣言カットイン', accentHex: '#e2bc63', secondaryHex: '#211216', patternKind: 'bankara_uchiwa', artKey: 'effect_bc_bankara_5', motionKind: 'bankara' },
  // deputy_reveal +5 (dr_26..dr_30)
  { id: 'dr_26', category: 'deputy_reveal', rarity: 'ultra_rare', name: '応援団の肩組み', description: '並び立つ団員モチーフの副官判明演出', accentHex: '#e2bc63', secondaryHex: '#10252e', patternKind: 'bankara_duo', artKey: 'effect_dr_bankara_1', motionKind: 'bankara' },
  { id: 'dr_27', category: 'deputy_reveal', rarity: 'ultra_rare', name: '応援団の交差旗', description: '二本の交差旗モチーフの副官判明演出', accentHex: '#e2bc63', secondaryHex: '#1c1528', patternKind: 'bankara_crossflag', artKey: 'effect_dr_bankara_2', motionKind: 'bankara' },
  { id: 'dr_28', category: 'deputy_reveal', rarity: 'ultra_rare', name: '応援団の敬礼', description: '帽子に手を添える敬礼モチーフの副官判明演出', accentHex: '#e2bc63', secondaryHex: '#0d261f', patternKind: 'bankara_salute', artKey: 'effect_dr_bankara_3', motionKind: 'bankara' },
  { id: 'dr_29', category: 'deputy_reveal', rarity: 'ultra_rare', name: '応援団の柏手', description: '白手袋の柏手モチーフの副官判明演出', accentHex: '#e2bc63', secondaryHex: '#152b23', patternKind: 'bankara_clasp', artKey: 'effect_dr_bankara_4', motionKind: 'bankara' },
  { id: 'dr_30', category: 'deputy_reveal', rarity: 'ultra_rare', name: '応援団の提灯あかり', description: '赤い提灯モチーフの副官判明演出', accentHex: '#e2bc63', secondaryHex: '#29150d', patternKind: 'bankara_lantern', artKey: 'effect_dr_bankara_5', motionKind: 'bankara' },
  // role_card +5 (rc_21..rc_25)
  { id: 'rc_21', category: 'role_card', rarity: 'ultra_rare', name: '応援団の旗印', description: '団旗と小マークのマイティ・役J演出', accentHex: '#e2bc63', secondaryHex: '#240b10', patternKind: 'bankara_rc_flag', artKey: 'effect_rc_bankara_1', motionKind: 'bankara' },
  { id: 'rc_22', category: 'role_card', rarity: 'ultra_rare', name: '応援団の鼓手', description: '和太鼓と小マークのマイティ・役J演出', accentHex: '#e2bc63', secondaryHex: '#2a160c', patternKind: 'bankara_rc_drum', artKey: 'effect_rc_bankara_2', motionKind: 'bankara' },
  { id: 'rc_23', category: 'role_card', rarity: 'ultra_rare', name: '応援団の扇手', description: '応援扇と小マークのマイティ・役J演出', accentHex: '#e2bc63', secondaryHex: '#2a1218', patternKind: 'bankara_rc_fan', artKey: 'effect_rc_bankara_3', motionKind: 'bankara' },
  { id: 'rc_24', category: 'role_card', rarity: 'ultra_rare', name: '応援団の喇叭', description: '応援ラッパと小マークのマイティ・役J演出', accentHex: '#e2bc63', secondaryHex: '#1b1d28', patternKind: 'bankara_rc_horn', artKey: 'effect_rc_bankara_4', motionKind: 'bankara' },
  { id: 'rc_25', category: 'role_card', rarity: 'ultra_rare', name: '応援団の纏', description: '纏飾りと小マークのマイティ・役J演出', accentHex: '#e2bc63', secondaryHex: '#102520', patternKind: 'bankara_rc_matoi', artKey: 'effect_rc_bankara_5', motionKind: 'bankara' },
];

export const GACHA_CATALOG: readonly GachaCatalogItem[] = [
  ...buildBaseStamps(), // 32 (21 legacy + 11 bankara ultra_rare)
  ...buildStampVariants(), // 125
  ...buildSequentialItems('cs', 'card_surface', { normal: 24, rare: 12, jackpot: 4 }, SURFACE_PALETTES, SURFACE_VARIANTS), // 40
  ...buildSequentialItems('cb', 'card_back', { normal: 24, rare: 12, jackpot: 4 }, BACK_PRESETS, BACK_VARIANTS), // 40
  ...buildSequentialItems('vm', 'victory_motion', { normal: 18, rare: 9, jackpot: 3 }, VICTORY_PRESETS, VICTORY_VARIANTS), // 30
  ...buildSequentialItems('bc', 'bid_cutin', { normal: 18, rare: 9, jackpot: 3 }, CUTIN_PRESETS, CUTIN_VARIANTS), // 30
  ...buildSequentialItems('dr', 'deputy_reveal', { normal: 15, rare: 7, jackpot: 3 }, DEPUTY_PRESETS, DEPUTY_VARIANTS), // 25
  ...buildSequentialItems('rc', 'role_card', { normal: 12, rare: 6, jackpot: 2 }, ROLE_CARD_PRESETS, ROLE_CARD_VARIANTS).map((item, idx) =>
    idx === 0
      ? {
          ...item,
          name: '基本（♠・王子）',
          description: 'マイティの♠と役Jの王子の基本演出',
        }
      : item,
  ), // 20
  ...BANKARA_ULTRA_EFFECTS, // 20 (5 per effect category)
];

const CATALOG_BY_ID = new Map<string, GachaCatalogItem>(GACHA_CATALOG.map(item => [item.id, item]));

export function findGachaItemById(itemId: string | null | undefined): GachaCatalogItem | null {
  if (typeof itemId !== 'string' || !itemId) return null;
  return CATALOG_BY_ID.get(itemId) ?? null;
}

export function getGachaItemsByCategory(category: GachaCategory): readonly GachaCatalogItem[] {
  return GACHA_CATALOG.filter(item => item.category === category);
}

export function isCosmeticSlotItem(itemId: string | null | undefined, slot: CosmeticSlot): boolean {
  const item = findGachaItemById(itemId);
  return item !== null && item.category === slot;
}
