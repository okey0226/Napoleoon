import { BANKARA_STAMPS, FREE_STAMP_IDS, type BankaraStamp } from './rankedHelpers.ts';

export const RANKED_FIRST_POINTS = 100;
export const RANKED_SECOND_POINTS = 50;
export const COM_WIN_POINTS = 50;
export const FRIEND_WIN_POINTS = 50;

export const GACHA_PULL_COST = 100;
export const STAMP_LOADOUT_MAX = 4;
export const GACHA_TOTAL_ITEMS = 331;

export type GachaRarity = 'normal' | 'rare' | 'jackpot';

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
};

export const GACHA_RARITY_BASE_WEIGHTS: Record<GachaRarity, number> = {
  normal: 70,
  rare: 25,
  jackpot: 5,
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
// 331-item deterministic Gacha Catalog (ALL non-starter items are gacha-only)
// Exact distribution:
//   stamp         :  21 (13 normal /  6 rare /  2 jackpot)
//   stamp_variant : 125 (75 normal / 38 rare / 12 jackpot)
//   card_surface  :  40 (24 normal / 12 rare /  4 jackpot)
//   card_back     :  40 (24 normal / 12 rare /  4 jackpot)
//   victory_motion:  30 (18 normal /  9 rare /  3 jackpot)
//   bid_cutin     :  30 (18 normal /  9 rare /  3 jackpot)
//   deputy_reveal :  25 (15 normal /  7 rare /  3 jackpot)
//   role_card     :  20 (12 normal /  6 rare /  2 jackpot)
//   TOTAL         : 331 (199 normal / 99 rare / 33 jackpot)
// ---------------------------------------------------------------------------

function buildBaseStamps(): GachaCatalogItem[] {
  const nonStarter = BANKARA_STAMPS.filter(s => !FREE_STAMP_SET.has(s.id));
  // 21 stamps -> 13 normal (0..12), 6 rare (13..18), 2 jackpot (19..20)
  return nonStarter.map((stamp, idx) => {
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
    title: '白磁印章フレーム',
    desc: '白磁の丸印と朱色の二重線で引き締めた端正な仕立て',
    patternKind: 'porcelain',
    accent: '#e85d50',
    secondary: '#f6efe4',
  },
  {
    v: 2,
    title: '浅葱レトロ切手',
    desc: '目打ち枠と古紙の風合いを添えたレトロ切手デザイン',
    patternKind: 'postage',
    accent: '#4ea3c8',
    secondary: '#e9f2f7',
  },
  {
    v: 3,
    title: '花嵐桜フレーム',
    desc: '淡い桜吹雪と蒔絵調の円環が彩る華やかな差分',
    patternKind: 'sakura',
    accent: '#e6789c',
    secondary: '#fdecf2',
  },
  {
    v: 4,
    title: '翠玉箔押し枠',
    desc: '深緑の絨毯色に金箔の隅飾りを施した上質な限定枠',
    patternKind: 'emerald_foil',
    accent: '#48b884',
    secondary: '#ffd978',
  },
  {
    v: 5,
    title: '極彩金襴ホロ',
    desc: '金襴の唐草紋と虹色の光沢が瞬く特別仕様のスタンプ',
    patternKind: 'imperial_holo',
    accent: '#ffd257',
    secondary: '#ff6f61',
  },
];

function buildStampVariants(): GachaCatalogItem[] {
  const items: GachaCatalogItem[] = [];
  // 25 stamps × 5 variants = 125
  // normal = 75 (v1, v2, v3 for all 25 stamps)
  // rare   = 38 (v4 for all 25 stamps [25] + v5 for first 13 stamps [13])
  // jackpot = 12 (v5 for last 12 stamps)
  BANKARA_STAMPS.forEach((stamp, stampIdx) => {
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
  { namePrefix: '和紙生成り', desc: '手漉き和紙の温もりを残した落ち着いた生成り札面', accentHex: '#f6efe0', secondaryHex: '#8d6e47', patternKind: 'washi' },
  { namePrefix: '象牙角丸', desc: '滑らかな象牙地に細身の二重枠を描いた端正な札面', accentHex: '#f8f2e4', secondaryHex: '#5c4b3b', patternKind: 'ivory' },
  { namePrefix: '月白藍縁', desc: '冴えた月白の紙肌に藍色の細線を走らせた清冽な札面', accentHex: '#f0f5fa', secondaryHex: '#2f5378', patternKind: 'indigo_rim' },
  { namePrefix: '薄桜絹地', desc: 'ほのかな桜色の地に細やかな絹目を重ねた雅な札面', accentHex: '#fdf1f3', secondaryHex: '#9d435a', patternKind: 'silk_rose' },
  { namePrefix: '若草文様', desc: '爽やかな若草の差し色が隅で映える軽快な札面', accentHex: '#f1f7f0', secondaryHex: '#3c6e4e', patternKind: 'meadow' },
  { namePrefix: '琥珀アンティーク', desc: '古書のような淡い琥珀縁と幾何学角飾りの札面', accentHex: '#f7edd9', secondaryHex: '#9c6221', patternKind: 'amber_folio' },
  { namePrefix: '銀鼠アールデコ', desc: '大正ロマンの幾何線と銀鼠の陰影が引き立つ札面', accentHex: '#f2f3f5', secondaryHex: '#485260', patternKind: 'deco_silver' },
  { namePrefix: '翡翠唐草', desc: '翡翠色の唐草が四隅を飾る端正な札面', accentHex: '#eef6f3', secondaryHex: '#1f6f5b', patternKind: 'jade_scroll' },
  { namePrefix: '金襴皇冠', desc: '箔押し王冠紋を淡く中央へ据えた格調ある札面', accentHex: '#fbf5e6', secondaryHex: '#b88625', patternKind: 'crest_crown', artKey: 'crest_crown' },
  { namePrefix: '紅花紋章', desc: '紅花の透かし紋章が雅に浮かぶ貴賓ある札面', accentHex: '#fcf2f0', secondaryHex: '#9e2b2b', patternKind: 'crest_floral', artKey: 'crest_floral' },
];

const SURFACE_TIER_NAMES: readonly { suffix: string; rarity: GachaRarity; borderNote: string }[] = [
  // 24 normal (indices 0..23)
  { suffix: '・一型', rarity: 'normal', borderNote: '一重細枠仕上げ' },
  { suffix: '・二型', rarity: 'normal', borderNote: '角丸二重枠仕上げ' },
  { suffix: '・点線枠', rarity: 'normal', borderNote: '切手風点線飾り' },
  // Note: generated cleanly by exact rarity schedule below
];
void SURFACE_TIER_NAMES;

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
      name: `${preset.namePrefix}「${variant.label}」`,
      description: `${preset.desc}（${variant.descSuffix}）`,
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
  { label: '平織', descSuffix: 'すっきりとした一重枠', motionKind: 'plain' },
  { label: '二重罫', descSuffix: '精細な二重罫線フレーム', motionKind: 'double' },
  { label: '角紋', descSuffix: '四隅の装飾罫をあしらった仕立て', motionKind: 'corner' },
  { label: '箔透かし', descSuffix: '中央透かし紋が淡く浮かぶ特別仕上げ', motionKind: 'watermark' },
] as const;

const BACK_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '蒼天羅針盤', desc: '深藍と金羅針盤が瞬く夜天の札裏', accentHex: '#10213b', secondaryHex: '#d4af5e', patternKind: 'compass', artKey: 'card_art_1' },
  { namePrefix: '朱漆菊紋', desc: '深い朱漆と金麻の葉が調和する古典菊紋の札裏', accentHex: '#7a1216', secondaryHex: '#e6c068', patternKind: 'chrysanthemum', artKey: 'card_art_2' },
  { namePrefix: '青磁銀杏格子', desc: '翡翠青磁に銀杏の陽光が広がるアールデコ調の札裏', accentHex: '#135443', secondaryHex: '#dec48a', patternKind: 'ginkgo', artKey: 'card_art_3' },
  { namePrefix: '桜鼠墨流し', desc: '桜鼠と深紫の桜花が優美に舞う札裏', accentHex: '#4f2438', secondaryHex: '#dfa3b2', patternKind: 'sakura', artKey: 'card_art_4' },
  { namePrefix: '白亜大理石', desc: '象牙大理石に月桂樹の金飾りを施した気品の札裏', accentHex: '#ede3d1', secondaryHex: '#a88132', patternKind: 'marble', artKey: 'card_art_5' },
  { namePrefix: '黒曜月波', desc: '黒曜の夜海に銀の青海波と三日月が浮かぶ札裏', accentHex: '#121417', secondaryHex: '#b8c3cf', patternKind: 'moonwave', artKey: 'card_art_6' },
  { namePrefix: '琥珀金継ぎ', desc: '鼈甲琥珀の菱格子に金継ぎが走る趣深い札裏', accentHex: '#593010', secondaryHex: '#f0c766', patternKind: 'kintsugi', artKey: 'card_art_7' },
  { namePrefix: '氷晶七宝', desc: '澄んだ氷蒼の結晶格子が輝く冷涼な札裏', accentHex: '#8ba8c4', secondaryHex: '#eaf2fa', patternKind: 'crystal', artKey: 'card_art_8' },
  { namePrefix: '藍染矢絣', desc: '伝統の矢絣文様を端正に織り込んだ札裏', accentHex: '#1b3556', secondaryHex: '#9ac1e6', patternKind: 'yagasuri' },
  { namePrefix: '茜雲唐草', desc: '茜色の雲間に金唐草が連なる華やぎの札裏', accentHex: '#6c2420', secondaryHex: '#f0b26c', patternKind: 'karakusa' },
];

const BACK_VARIANTS = [
  { label: '正紋', descSuffix: '端正な縁取りと中心紋', motionKind: 'classic' },
  { label: '幾何格子', descSuffix: '緻密な格子地紋を重ねた仕立て', motionKind: 'lattice' },
  { label: '金縁箔', descSuffix: '外周に金色光沢縁を加えた上質仕様', motionKind: 'gilded' },
  { label: '極彩色光沢', descSuffix: '角度で微細に煌めく最上位仕上げ', motionKind: 'prismatic' },
] as const;

const VICTORY_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '覇王日輪ファンファーレ', desc: '紅絨毯に日輪の光条と紙吹雪が降り注ぐ祝勝演出', accentHex: '#ffd257', secondaryHex: '#9b1c26', patternKind: 'sunburst', artKey: 'banner_1' },
  { namePrefix: '紫電制覇の儀', desc: '群青の稲妻と金枠が夜空を切り裂く勝利モーション', accentHex: '#67b7ff', secondaryHex: '#192964', patternKind: 'thunder', artKey: 'banner_2' },
  { namePrefix: '翠玉日蝕祝祭', desc: '翠の月輪から桜花と光条が溢れる雅な勝利モーション', accentHex: '#69e2a4', secondaryHex: '#124a38', patternKind: 'eclipse', artKey: 'banner_3' },
  { namePrefix: '紅蓮轟天凱旋', desc: '紅蓮の波動輪が幾重にも広がる圧巻の凱旋演出', accentHex: '#ff7043', secondaryHex: '#3b0b08', patternKind: 'shockring', artKey: 'banner_4' },
  { namePrefix: '黄金花吹雪', desc: '金箔と桜吹雪が卓上を舞い踊る優美な勝利演出', accentHex: '#f7c95c', secondaryHex: '#d86c88', patternKind: 'confetti' },
  { namePrefix: '銀河流星祝砲', desc: '漆黒に黄金の星条が尾を引いて咲く夜天祝砲演出', accentHex: '#f5dc82', secondaryHex: '#1a2342', patternKind: 'meteor' },
];

const VICTORY_VARIANTS = [
  { label: '序章', descSuffix: '軽快な祝砲アニメーション', motionKind: 'light' },
  { label: '花形', descSuffix: '二段の光条が広がる華麗仕様', motionKind: 'bloom' },
  { label: '大観', descSuffix: '王冠紋と連発粒子が舞う豪華仕様', motionKind: 'grand' },
  { label: '祝典', descSuffix: '金花びらが満ちる祝福仕様', motionKind: 'gala' },
  { label: '真打', descSuffix: '特大光輪が炸裂する最高峰演出', motionKind: 'zenith' },
] as const;

const CUTIN_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '蒼雷一閃', desc: '蒼い電光と集中線が走る17+宣言カットイン', accentHex: '#70b8ff', secondaryHex: '#0f2042', patternKind: 'lightning', artKey: 'banner_2' },
  { namePrefix: '紅蓮宣誓', desc: '燃える朱の衝撃波が響く気迫の宣言カットイン', accentHex: '#ff6f47', secondaryHex: '#2f0a06', patternKind: 'crimson_slash', artKey: 'banner_4' },
  { namePrefix: '翠風刃紋', desc: '翠光の風斬りが横切る端正な宣言カットイン', accentHex: '#5ce0a8', secondaryHex: '#0e3326', patternKind: 'wind_blade', artKey: 'banner_3' },
  { namePrefix: '金糸勅令', desc: '紅絹に金冠の閃きが差し込む荘厳なカットイン', accentHex: '#ffd569', secondaryHex: '#63121c', patternKind: 'royal_decree', artKey: 'banner_1' },
  { namePrefix: '白銀残像', desc: '鋭い白銀の斜線帯が閃く俊敏な宣言カットイン', accentHex: '#dce6f2', secondaryHex: '#2c3849', patternKind: 'silver_streak' },
  { namePrefix: '紫苑覇気', desc: '高貴な紫苑の光帯が湧き立つ威風堂々のカットイン', accentHex: '#cf8aff', secondaryHex: '#2a1640', patternKind: 'violet_aura' },
];

const CUTIN_VARIANTS = [
  { label: '一文字', descSuffix: '鋭く横切る帯型カットイン', motionKind: 'ribbon' },
  { label: '斜断', descSuffix: '斜め一閃の疾走カットイン', motionKind: 'diagonal' },
  { label: '双閃', descSuffix: '上下二段で挟み込む迫力演出', motionKind: 'twin' },
  { label: '金縁印', descSuffix: '宣言数の朱印が弾ける特別演出', motionKind: 'seal_burst' },
  { label: '極光', descSuffix: '光輪とともに轟く最上位カットイン', motionKind: 'halo' },
] as const;

const DEPUTY_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '紅花顕現', desc: '紅花の紋章が席元で開花する副官判明演出', accentHex: '#ff8ea3', secondaryHex: '#6e1928', patternKind: 'floral_bloom', artKey: 'crest_floral' },
  { namePrefix: '黄金双剣盟約', desc: '黄金王冠と交差剣が瞬く副官誓約演出', accentHex: '#ffd86b', secondaryHex: '#182848', patternKind: 'crown_oath', artKey: 'crest_crown' },
  { namePrefix: '月光脚光', desc: '淡い銀月のスポットライトが席を照らす演出', accentHex: '#9ed2ff', secondaryHex: '#152538', patternKind: 'moon_spot' },
  { namePrefix: '翠桜密使', desc: '翠光と花びらが舞い降ちる優美な判明演出', accentHex: '#6ce6af', secondaryHex: '#17382b', patternKind: 'jade_petal', artKey: 'banner_3' },
  { namePrefix: '朱雀召喚印', desc: '朱の紋様輪が回転して結ばれる判明演出', accentHex: '#ff7d57', secondaryHex: '#3c120d', patternKind: 'scarlet_seal', artKey: 'banner_4' },
];

const DEPUTY_VARIANTS = [
  { label: '灯火', descSuffix: '柔らかく席を照らす合図', motionKind: 'glow' },
  { label: '印章', descSuffix: '副官の朱印が浮かぶ合図', motionKind: 'stamp' },
  { label: '波紋', descSuffix: '二重の光輪が広がる合図', motionKind: 'ripple' },
  { label: '飛花', descSuffix: '花弁の閃きを伴う華麗な合図', motionKind: 'petal' },
  { label: '凱歌', descSuffix: '金紋章が燦然と輝く上位演出', motionKind: 'crest' },
] as const;

const ROLE_CARD_PRESETS: readonly MotifPreset[] = [
  { namePrefix: '黒剣閃光', desc: '♠A・正J・裏Jの一閃を際立たせる鋭利な斬光演出', accentHex: '#ffe078', secondaryHex: '#1e2738', patternKind: 'blade_flash', artKey: 'banner_2' },
  { namePrefix: '紅炎覇道', desc: '特権札の投入を炎の輪で刻む重厚な演出', accentHex: '#ff744d', secondaryHex: '#3a0b08', patternKind: 'flame_ring', artKey: 'banner_4' },
  { namePrefix: '翠玉天啓', desc: '澄んだ翠光輪が場札へ走る清冽な演出', accentHex: '#6ef0b4', secondaryHex: '#103b2c', patternKind: 'emerald_ring', artKey: 'banner_3' },
  { namePrefix: '王冠星芒', desc: '金の星芒が卓中央へ収束する荘厳な演出', accentHex: '#ffd15c', secondaryHex: '#611622', patternKind: 'royal_star', artKey: 'banner_1' },
];

const ROLE_CARD_VARIANTS = [
  { label: '閃き', descSuffix: '素早い光の残像', motionKind: 'spark' },
  { label: '衝撃波', descSuffix: '広がる細身の光輪', motionKind: 'pulse' },
  { label: '十字星', descSuffix: '交差する星光の斬撃', motionKind: 'cross' },
  { label: '稲妻紋', descSuffix: '紫電の縁取りが走る演出', motionKind: 'arc' },
  { label: '覇者光輪', descSuffix: '二重星芒が炸裂する上位演出', motionKind: 'nova' },
] as const;

export const GACHA_CATALOG: readonly GachaCatalogItem[] = [
  ...buildBaseStamps(), // 21
  ...buildStampVariants(), // 125
  ...buildSequentialItems('cs', 'card_surface', { normal: 24, rare: 12, jackpot: 4 }, SURFACE_PALETTES, SURFACE_VARIANTS), // 40
  ...buildSequentialItems('cb', 'card_back', { normal: 24, rare: 12, jackpot: 4 }, BACK_PRESETS, BACK_VARIANTS), // 40
  ...buildSequentialItems('vm', 'victory_motion', { normal: 18, rare: 9, jackpot: 3 }, VICTORY_PRESETS, VICTORY_VARIANTS), // 30
  ...buildSequentialItems('bc', 'bid_cutin', { normal: 18, rare: 9, jackpot: 3 }, CUTIN_PRESETS, CUTIN_VARIANTS), // 30
  ...buildSequentialItems('dr', 'deputy_reveal', { normal: 15, rare: 7, jackpot: 3 }, DEPUTY_PRESETS, DEPUTY_VARIANTS), // 25
  ...buildSequentialItems('rc', 'role_card', { normal: 12, rare: 6, jackpot: 2 }, ROLE_CARD_PRESETS, ROLE_CARD_VARIANTS), // 20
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
