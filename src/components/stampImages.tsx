import { useEffect, useState } from 'react';
import { findBankaraStamp, parseStampVariantId } from '../utils/rankedHelpers.ts';

const STAMP_IMAGE_MODULES = import.meta.glob<string>('../assets/images/stamps/stamp_*.png', {
  eager: true,
  import: 'default',
});

const STAMP_VARIANT_LOADERS = import.meta.glob<string>('../assets/images/stamps/variants/*.png', {
  eager: false,
  import: 'default',
});

const STAMP_URLS_BY_BASE_ID: Record<string, string> = {};
for (const [path, url] of Object.entries(STAMP_IMAGE_MODULES)) {
  const m = path.match(/stamp_([a-z0-9_]+)\.png$/);
  if (m) {
    STAMP_URLS_BY_BASE_ID[m[1]] = url;
  }
}

const VARIANT_LOADER_BY_ID: Record<string, () => Promise<string>> = {};
for (const [path, loader] of Object.entries(STAMP_VARIANT_LOADERS)) {
  const m = path.match(/([a-z0-9_]+__v[1-5])\.png$/);
  if (m) {
    VARIANT_LOADER_BY_ID[m[1]] = loader;
  }
}

const RESOLVED_VARIANT_URLS = new Map<string, string>();

export function getStampImageUrl(stampOrVariantId: string | null | undefined): string | null {
  if (!stampOrVariantId) return null;
  const parsed = parseStampVariantId(stampOrVariantId);
  if (!parsed) return null;
  if (parsed.variantIndex) {
    const key = `${parsed.baseId}__v${parsed.variantIndex}`;
    const cached = RESOLVED_VARIANT_URLS.get(key);
    if (cached) return cached;
  }
  return STAMP_URLS_BY_BASE_ID[parsed.baseId] ?? null;
}

export interface StampVariantTreatment {
  variantIndex: number | null;
  badgeText: string | null;
  ringClass: string;
  frameStyle: React.CSSProperties;
  isHolo: boolean;
}

export function getStampVariantTreatment(stampOrVariantId: string): StampVariantTreatment {
  const parsed = parseStampVariantId(stampOrVariantId);
  const v = parsed?.variantIndex ?? null;
  const stamp = findBankaraStamp(stampOrVariantId);
  const accent = stamp?.accentHex ?? '#e1bc70';

  switch (v) {
    case 1:
      return {
        variantIndex: 1,
        badgeText: '白枠',
        ringClass: 'ring-2 ring-[#e85d50] bg-[#faf4ea]',
        frameStyle: { boxShadow: 'inset 0 0 0 2px #f6efe4, 0 2px 10px rgba(232,93,80,0.35)' },
        isHolo: false,
      };
    case 2:
      return {
        variantIndex: 2,
        badgeText: '青枠',
        ringClass: 'ring-2 ring-dashed ring-[#4ea3c8] bg-[#eef5fa]',
        frameStyle: { boxShadow: 'inset 0 0 0 2px #d7ebf5, 0 2px 10px rgba(78,163,200,0.35)' },
        isHolo: false,
      };
    case 3:
      return {
        variantIndex: 3,
        badgeText: '桜枠',
        ringClass: 'ring-2 ring-[#e6789c] bg-[#fdf1f5]',
        frameStyle: { boxShadow: 'inset 0 0 8px rgba(230,120,156,0.35), 0 2px 10px rgba(230,120,156,0.35)' },
        isHolo: false,
      };
    case 4:
      return {
        variantIndex: 4,
        badgeText: '緑金',
        ringClass: 'ring-2 ring-[#ffd978] bg-[#10382c]',
        frameStyle: { boxShadow: 'inset 0 0 10px rgba(72,184,132,0.45), 0 0 14px rgba(255,217,120,0.45)' },
        isHolo: false,
      };
    case 5:
      return {
        variantIndex: 5,
        badgeText: '虹枠',
        ringClass: 'ring-2 ring-[#ffe38f]',
        frameStyle: {
          background: 'linear-gradient(135deg, rgba(255,227,143,0.35), rgba(255,111,97,0.3), rgba(107,230,168,0.3))',
          boxShadow: 'inset 0 0 10px rgba(255,255,255,0.45), 0 0 16px rgba(255,210,87,0.6)',
        },
        isHolo: true,
      };
    default:
      return {
        variantIndex: null,
        badgeText: null,
        ringClass: 'bg-transparent',
        frameStyle: { filter: `drop-shadow(0 2px 6px ${accent}33)` },
        isHolo: false,
      };
  }
}

interface StampArtworkProps {
  stampId: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'hero';
  className?: string;
  alt?: string;
}

const SIZE_MAP: Record<NonNullable<StampArtworkProps['size']>, string> = {
  xs: 'w-8 h-8 rounded-lg',
  sm: 'w-11 h-11 rounded-xl',
  md: 'w-14 h-14 rounded-xl',
  lg: 'w-16 h-16 rounded-2xl',
  xl: 'w-20 h-20 rounded-2xl',
  hero: 'w-24 h-24 sm:w-28 sm:h-28 rounded-2xl',
};

export function StampArtwork({ stampId, size = 'md', className = '', alt }: StampArtworkProps) {
  const [failed, setFailed] = useState(false);
  const stamp = findBankaraStamp(stampId);
  const parsed = parseStampVariantId(stampId);
  const variantKey = parsed?.variantIndex ? `${parsed.baseId}__v${parsed.variantIndex}` : null;
  const [variantUrl, setVariantUrl] = useState<string | null>(() =>
    variantKey ? (RESOLVED_VARIANT_URLS.get(variantKey) ?? null) : null,
  );
  const baseUrl = parsed ? (STAMP_URLS_BY_BASE_ID[parsed.baseId] ?? null) : null;
  const url = variantUrl ?? baseUrl;
  const treatment = getStampVariantTreatment(stampId);

  useEffect(() => {
    setFailed(false);
    if (!variantKey) {
      setVariantUrl(null);
      return;
    }
    const cached = RESOLVED_VARIANT_URLS.get(variantKey);
    if (cached) {
      setVariantUrl(cached);
      return;
    }
    const loader = VARIANT_LOADER_BY_ID[variantKey];
    if (!loader) {
      setVariantUrl(null);
      return;
    }
    let cancelled = false;
    loader()
      .then(resolved => {
        if (!resolved) return;
        RESOLVED_VARIANT_URLS.set(variantKey, resolved);
        if (!cancelled) setVariantUrl(resolved);
      })
      .catch(() => {
        // fallback to base image
      });
    return () => {
      cancelled = true;
    };
  }, [stampId, variantKey]);

  const sizeClass = SIZE_MAP[size];

  if (!url || failed) {
    return (
      <span
        className={`relative inline-flex flex-col items-center justify-center shrink-0 overflow-hidden bg-[#361414] border border-[#e1bc70]/65 font-display font-bold text-[#ffe6c4] select-none px-1 text-center ${sizeClass} ${className}`}
        aria-label={alt || stamp?.text || 'スタンプ'}
      >
        <span className={size === 'hero' ? 'text-3xl leading-none' : size === 'lg' || size === 'xl' ? 'text-lg leading-none' : 'text-xs leading-none'}>
          {stamp?.seal || '印'}
        </span>
        {stamp?.text && !stamp.isTextlessDance && size !== 'xs' && (
          <span className="mt-0.5 text-[9px] leading-tight truncate max-w-full">
            {stamp.text}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 overflow-hidden select-none ${sizeClass} ${treatment.variantIndex ? `p-0.5 ${treatment.ringClass}` : ''} ${className}`}
      style={treatment.frameStyle}
    >
      <img
        src={url}
        alt={alt || stamp?.text || ''}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain pointer-events-none"
      />
      {treatment.isHolo && !variantUrl && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-35 mix-blend-screen bg-gradient-to-tr from-transparent via-white/60 to-amber-200/40"
        />
      )}
    </span>
  );
}
