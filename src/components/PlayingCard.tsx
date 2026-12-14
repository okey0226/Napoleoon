import { useEffect, useState } from 'react';
import type { Card } from '../game/constants.ts';
import { useCardSkin } from './CardSkinContext.tsx';
import { getCardBackSpec, getCardSurfaceSpec } from './cardSkins.ts';

interface PlayingCardProps {
  card: Pick<Card, 'suit' | 'rank'> & { id?: string };
  size?: 'xs' | 'sm' | 'md' | 'lg';
  playable?: boolean;
  selected?: boolean;
  disabled?: boolean;
  protectedCard?: boolean;
  faceDown?: boolean;
  onClick?: () => void;
  className?: string;
  surfaceSkinOverride?: string | null;
  backSkinOverride?: string | null;
}

const SIZE_CLASSES: Record<NonNullable<PlayingCardProps['size']>, string> = {
  xs: 'shrink-0 w-8 h-11 rounded-[5px]',
  sm: 'shrink-0 w-12 h-[68px] rounded-[7px]',
  md: 'shrink-0 w-[45px] h-[64px] sm:w-[54px] sm:h-[78px] rounded-[7px]',
  lg: 'shrink-0 w-16 h-[92px] sm:w-[70px] sm:h-[100px] rounded-[9px]',
};

const INDEX_CLASSES: Record<NonNullable<PlayingCardProps['size']>, { rank: string; suit: string }> = {
  xs: { rank: 'left-[3px] top-[2px] text-[10px]', suit: 'left-[3px] top-[13px] text-[10px]' },
  sm: { rank: 'left-[5px] top-[4px] text-[14px]', suit: 'left-[6px] top-[20px] text-[13px]' },
  md: {
    rank: 'left-[4px] top-[4px] sm:left-[5px] sm:top-[4px] text-[14px] sm:text-[16px]',
    suit: 'left-[5px] top-[20px] sm:left-[6px] sm:top-[23px] text-[13px] sm:text-[15px]',
  },
  lg: { rank: 'left-[6px] top-[5px] text-[18px] sm:text-[20px]', suit: 'left-[7px] top-[26px] text-[16px] sm:text-[18px]' },
};

export function PlayingCard({
  card,
  size = 'md',
  playable = false,
  selected = false,
  disabled = false,
  protectedCard = false,
  faceDown = false,
  onClick,
  className = '',
  surfaceSkinOverride,
  backSkinOverride,
}: PlayingCardProps) {
  const { equippedCardSurfaceId, equippedCardBackId } = useCardSkin();
  const activeSurfaceId = surfaceSkinOverride !== undefined ? surfaceSkinOverride : equippedCardSurfaceId;
  const activeBackId = backSkinOverride !== undefined ? backSkinOverride : equippedCardBackId;

  const surfaceSpec = getCardSurfaceSpec(activeSurfaceId);
  const backSpec = getCardBackSpec(activeBackId);

  const [backImgFailed, setBackImgFailed] = useState(false);
  const [surfaceImgFailed, setSurfaceImgFailed] = useState(false);

  useEffect(() => {
    setBackImgFailed(false);
  }, [activeBackId]);

  useEffect(() => {
    setSurfaceImgFailed(false);
  }, [activeSurfaceId]);

  const isRed = card.suit === '♥' || card.suit === '♦';
  const sizeClass = SIZE_CLASSES[size];
  const idxClass = INDEX_CLASSES[size];

  if (faceDown) {
    if (!backSpec) {
      return (
        <div
          className={`relative select-none card-back-pattern shadow-md ${sizeClass} ${className}`}
          aria-hidden="true"
        />
      );
    }

    return (
      <div
        className={`relative select-none overflow-hidden shadow-md border ${sizeClass} ${className}`}
        style={{
          backgroundColor: backSpec.baseHex,
          borderColor: backSpec.gilded ? '#e6c36a' : `${backSpec.accentHex}99`,
          boxShadow: backSpec.prismatic
            ? `0 0 12px ${backSpec.accentHex}55, inset 0 0 0 1px ${backSpec.accentHex}88`
            : `inset 0 0 0 1px ${backSpec.accentHex}55`,
        }}
        aria-hidden="true"
      >
        {backSpec.artUrl && !backImgFailed ? (
          <img
            src={backSpec.artUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setBackImgFailed(true)}
            className="w-full h-full object-cover pointer-events-none"
          />
        ) : (
          <svg viewBox="0 0 48 68" className="w-full h-full pointer-events-none" preserveAspectRatio="none">
            <defs>
              <pattern id={`pat-${backSpec.id}`} width="12" height="12" patternUnits="userSpaceOnUse">
                <path
                  d={
                    backSpec.overlayVariant === 'lattice'
                      ? 'M0 6 L6 0 L12 6 L6 12 Z'
                      : 'M0 0 L12 12 M12 0 L0 12'
                  }
                  stroke={backSpec.accentHex}
                  strokeOpacity="0.45"
                  strokeWidth="0.9"
                  fill="none"
                />
              </pattern>
            </defs>
            <rect width="48" height="68" fill={backSpec.baseHex} />
            <rect x="3" y="3" width="42" height="62" rx="3" fill={`url(#pat-${backSpec.id})`} stroke={backSpec.accentHex} strokeWidth="1" strokeOpacity="0.7" />
            <circle cx="24" cy="34" r="9" fill={backSpec.baseHex} stroke={backSpec.accentHex} strokeWidth="1.2" />
            <path d="M24 27 L29 34 L24 41 L19 34 Z" fill={backSpec.accentHex} fillOpacity="0.85" />
          </svg>
        )}
        {backSpec.prismatic && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-transparent via-white/25 to-amber-200/20 mix-blend-screen"
          />
        )}
      </div>
    );
  }

  const interactiveClasses = disabled
    ? 'opacity-40 saturate-75 cursor-not-allowed shadow-[0_2px_6px_rgba(0,0,0,0.28)]'
    : onClick
      ? playable
        ? 'cursor-pointer hover:-translate-y-1.5 active:scale-[0.97] transition-transform duration-150 shadow-[0_3px_10px_rgba(0,0,0,0.35)]'
        : 'cursor-pointer transition-transform duration-150'
      : 'shadow-[0_3px_9px_rgba(0,0,0,0.32)]';

  const selectedRing = selected
    ? '-translate-y-3 z-20 ring-2 ring-[#e1bc70] border-[#e1bc70] shadow-[0_10px_20px_rgba(225,188,112,0.4)]'
    : surfaceSpec
      ? ''
      : 'border-[#e2e5df]/90';

  const inlineSurfaceStyle: React.CSSProperties | undefined = surfaceSpec
    ? {
        background: surfaceSpec.backgroundCss,
        borderColor: selected ? '#e1bc70' : `${surfaceSpec.borderColor}88`,
        boxShadow: selected ? undefined : surfaceSpec.innerBorderCss,
      }
    : undefined;

  const textStyleColor = surfaceSpec
    ? { color: isRed ? surfaceSpec.redColor : surfaceSpec.blackColor }
    : undefined;
  const fallbackColorClass = surfaceSpec ? '' : isRed ? 'text-[#c6453f]' : 'text-[#19251f]';

  const content = (
    <>
      {surfaceSpec && (
        <>
          {surfaceSpec.crestArtUrl && !surfaceImgFailed ? (
            <img
              src={surfaceSpec.crestArtUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setSurfaceImgFailed(true)}
              className="pointer-events-none absolute right-0.5 bottom-0.5 w-[58%] h-[58%] object-contain opacity-22"
            />
          ) : (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1 bottom-0.5 leading-none select-none font-display"
              style={{
                color: surfaceSpec.watermarkColor,
                fontSize: size === 'xs' ? '9px' : size === 'sm' ? '14px' : size === 'lg' ? '22px' : '16px',
              }}
            >
              {surfaceSpec.watermarkText}
            </span>
          )}
          {surfaceSpec.cornerOrnament === 'foil' && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-[2px] rounded-[inherit] border border-[#d6b157]/35"
            />
          )}
        </>
      )}
      <span
        className={`relative z-10 absolute font-extrabold leading-none tracking-tight ${fallbackColorClass} ${idxClass.rank}`}
        style={textStyleColor}
      >
        {card.rank}
      </span>
      <span
        className={`relative z-10 absolute leading-none ${fallbackColorClass} ${idxClass.suit}`}
        style={textStyleColor}
      >
        {card.suit}
      </span>
      {protectedCard && (
        <span className="relative z-10 absolute top-1 right-1 text-[9px] font-bold text-[#9c6f18]" title="保護札">
          ★
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={selected}
        aria-label={`${card.suit}${card.rank}`}
        style={inlineSurfaceStyle}
        className={`relative overflow-hidden select-none bg-[#fbfaf6] border text-left ${sizeClass} ${selectedRing} ${interactiveClasses} ${className}`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      style={inlineSurfaceStyle}
      className={`relative overflow-hidden select-none bg-[#fbfaf6] border ${sizeClass} ${selectedRing} ${interactiveClasses} ${className}`}
    >
      {content}
    </div>
  );
}
