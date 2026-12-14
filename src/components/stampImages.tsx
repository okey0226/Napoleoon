import { useEffect, useState } from 'react';
import { findBankaraStamp, parseStampVariantId } from '../utils/rankedHelpers.ts';

const STAMP_IMAGE_MODULES = import.meta.glob<string>('../assets/images/stamps/stamp_*.png', {
  eager: true,
  import: 'default',
});

const STAMP_URLS_BY_BASE_ID: Record<string, string> = {};
for (const [path, url] of Object.entries(STAMP_IMAGE_MODULES)) {
  const m = path.match(/stamp_([a-z0-9_]+)\.png$/);
  if (m) {
    STAMP_URLS_BY_BASE_ID[m[1]] = url;
  }
}

export function getStampImageUrl(stampOrVariantId: string | null | undefined): string | null {
  if (!stampOrVariantId) return null;
  const parsed = parseStampVariantId(stampOrVariantId);
  if (!parsed) return null;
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
        badgeText: '白磁',
        ringClass: 'ring-2 ring-[#e85d50] bg-[#faf4ea]',
        frameStyle: { boxShadow: 'inset 0 0 0 2px #f6efe4, 0 2px 10px rgba(232,93,80,0.35)' },
        isHolo: false,
      };
    case 2:
      return {
        variantIndex: 2,
        badgeText: '切手',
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
        badgeText: '翠箔',
        ringClass: 'ring-2 ring-[#ffd978] bg-[#10382c]',
        frameStyle: { boxShadow: 'inset 0 0 10px rgba(72,184,132,0.45), 0 0 14px rgba(255,217,120,0.45)' },
        isHolo: false,
      };
    case 5:
      return {
        variantIndex: 5,
        badgeText: '極彩',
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
        ringClass: 'bg-[#f8f3e8]/95 border border-[#e1bc70]/55',
        frameStyle: { boxShadow: `0 2px 8px ${accent}33` },
        isHolo: false,
      };
  }
}

interface StampArtworkProps {
  stampId: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'hero';
  className?: string;
  alt?: string;
}

const SIZE_MAP: Record<NonNullable<StampArtworkProps['size']>, string> = {
  xs: 'w-7 h-7 rounded-md',
  sm: 'w-9 h-9 rounded-lg',
  md: 'w-12 h-12 rounded-xl',
  lg: 'w-16 h-16 rounded-2xl',
  hero: 'w-24 h-24 sm:w-28 sm:h-28 rounded-2xl',
};

export function StampArtwork({ stampId, size = 'md', className = '', alt }: StampArtworkProps) {
  const [failed, setFailed] = useState(false);
  const stamp = findBankaraStamp(stampId);
  const url = getStampImageUrl(stampId);
  const treatment = getStampVariantTreatment(stampId);

  useEffect(() => {
    setFailed(false);
  }, [stampId, url]);

  const sizeClass = SIZE_MAP[size];

  if (!url || failed) {
    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 overflow-hidden bg-[#361414] border border-[#e1bc70]/65 font-display font-bold text-[#ffe6c4] select-none ${sizeClass} ${className}`}
        aria-label={alt || stamp?.text || 'スタンプ'}
      >
        <span className={size === 'hero' ? 'text-4xl' : size === 'lg' ? 'text-2xl' : 'text-sm'}>
          {stamp?.seal || '印'}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 overflow-hidden p-0.5 select-none ${sizeClass} ${treatment.ringClass} ${className}`}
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
      {treatment.isHolo && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-35 mix-blend-screen bg-gradient-to-tr from-transparent via-white/60 to-amber-200/40"
        />
      )}
      {treatment.badgeText && size !== 'xs' && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 right-0 px-1 py-[1px] rounded-tl bg-[#091c17]/90 text-[8px] font-bold leading-none text-[#ffe29a] border-t border-l border-[#e1bc70]/45"
        >
          {treatment.badgeText}
        </span>
      )}
    </span>
  );
}
