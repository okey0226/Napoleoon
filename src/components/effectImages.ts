const EFFECT_SVG_MODULES: Record<string, string> =
  typeof window !== 'undefined'
    ? import.meta.glob<string>('../assets/images/effects/effect_*.svg', {
        eager: true,
        import: 'default',
      })
    : {};

const EFFECT_URLS_BY_ART_KEY: Record<string, string> = {};
for (const [path, url] of Object.entries(EFFECT_SVG_MODULES)) {
  const m = path.match(/(effect_[a-z0-9_]+)\.svg$/);
  if (m) {
    EFFECT_URLS_BY_ART_KEY[m[1]] = url;
  }
}

export function getEffectImageUrl(artKey: string | null | undefined): string | null {
  if (!artKey) return null;
  return EFFECT_URLS_BY_ART_KEY[artKey] ?? null;
}
