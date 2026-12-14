import { findGachaItemById } from '../utils/stampShop.ts';

const CARD_ART_MODULES = import.meta.glob<string>('../assets/images/cards/*', {
  eager: true,
  import: 'default',
});

const EFFECT_BANNER_MODULES = import.meta.glob<string>('../assets/images/effects/*', {
  eager: true,
  import: 'default',
});

export function resolveCardArtUrl(artKey?: string): string | null {
  if (!artKey) return null;
  for (const [path, url] of Object.entries(CARD_ART_MODULES)) {
    if (path.includes(artKey)) return url;
  }
  return null;
}

export function resolveEffectBannerUrl(artKey?: string): string | null {
  if (!artKey) return null;
  for (const [path, url] of Object.entries(EFFECT_BANNER_MODULES)) {
    if (path.includes(artKey)) return url;
  }
  return null;
}

export interface CardSurfaceVisualSpec {
  id: string;
  backgroundCss: string;
  borderColor: string;
  innerBorderCss: string;
  redColor: string;
  blackColor: string;
  watermarkText: string;
  watermarkColor: string;
  crestArtUrl: string | null;
  cornerOrnament: 'none' | 'dot' | 'diamond' | 'filigree' | 'foil';
}

export function getCardSurfaceSpec(itemId: string | null | undefined): CardSurfaceVisualSpec | null {
  if (!itemId) return null;
  const item = findGachaItemById(itemId);
  if (!item || item.category !== 'card_surface') return null;

  const numMatch = item.id.match(/(\d+)$/);
  const idx = numMatch ? Number(numMatch[1]) : 1;
  const kind = item.motionKind || 'plain';

  const watermarkGlyphs = ['✦', '❖', '❀', '♛', '✧', '❂', '❖', '✿', '♔', '❁'];
  const watermarkText = watermarkGlyphs[idx % watermarkGlyphs.length];
  const cornerMap: Record<string, CardSurfaceVisualSpec['cornerOrnament']> = {
    plain: 'dot',
    double: 'diamond',
    corner: 'filigree',
    watermark: 'foil',
  };

  return {
    id: item.id,
    backgroundCss: `linear-gradient(155deg, ${item.accentHex} 0%, #fffdf8 55%, ${item.accentHex} 100%)`,
    borderColor: item.secondaryHex,
    innerBorderCss:
      kind === 'double' || kind === 'watermark'
        ? `inset 0 0 0 2px ${item.secondaryHex}30, inset 0 0 0 4px ${item.secondaryHex}15`
        : `inset 0 0 0 1.5px ${item.secondaryHex}28`,
    redColor: '#c63b35',
    blackColor: '#15221c',
    watermarkText,
    watermarkColor: `${item.secondaryHex}2e`,
    crestArtUrl: resolveCardArtUrl(item.artKey),
    cornerOrnament: cornerMap[kind] || 'dot',
  };
}

export interface CardBackVisualSpec {
  id: string;
  baseHex: string;
  accentHex: string;
  artUrl: string | null;
  patternType: 'svg-lattice' | 'art-framed';
  overlayVariant: string;
  gilded: boolean;
  prismatic: boolean;
}

export function getCardBackSpec(itemId: string | null | undefined): CardBackVisualSpec | null {
  if (!itemId) return null;
  const item = findGachaItemById(itemId);
  if (!item || item.category !== 'card_back') return null;

  const artUrl = resolveCardArtUrl(item.artKey);
  return {
    id: item.id,
    baseHex: item.accentHex,
    accentHex: item.secondaryHex,
    artUrl,
    patternType: artUrl ? 'art-framed' : 'svg-lattice',
    overlayVariant: item.motionKind || 'classic',
    gilded: item.motionKind === 'gilded' || item.motionKind === 'prismatic' || item.rarity === 'rare' || item.rarity === 'jackpot',
    prismatic: item.motionKind === 'prismatic' || item.rarity === 'jackpot',
  };
}
