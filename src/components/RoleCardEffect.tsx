import { useEffect, useState } from 'react';
import type { Suit } from '../game/constants.ts';
import type { RoleCardVisualKind } from '../utils/roleCardEffect.ts';
import { findGachaItemById, isCosmeticSlotItem } from '../utils/stampShop.ts';
import { getEffectImageUrl } from './effectImages.ts';

export interface RoleCardEffectViewProps {
  roleKind: RoleCardVisualKind;
  suit: Suit;
  equippedItemId?: string | null;
  effectKey?: string | number;
}

function SuitPipSvg({
  suit,
  x = 0,
  y = 0,
  size = 18,
  color,
  stroke,
  strokeWidth = 0,
}: {
  suit: Suit;
  x?: number;
  y?: number;
  size?: number;
  color: string;
  stroke?: string;
  strokeWidth?: number;
}) {
  return (
    <g transform={`translate(${x}, ${y}) scale(${size / 24})`}>
      {suit === '♠' && (
        <path
          d="M12 2.2C9.1 6.3 4.2 9.4 4.2 14.1c0 2.8 2.1 4.6 4.6 4.6 1.3 0 2.3-.6 2.8-1.4-.1 1.6-.8 3-2 4.3h4.8c-1.2-1.3-1.9-2.7-2-4.3.5.8 1.5 1.4 2.8 1.4 2.5 0 4.6-1.8 4.6-4.6C19.8 9.4 14.9 6.3 12 2.2Z"
          fill={color}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      )}
      {suit === '♥' && (
        <path
          d="M12 20.6C7.1 17 3.8 13.4 3.8 9.3c0-2.6 2-4.7 4.6-4.7 1.5 0 2.9.8 3.6 2 .7-1.2 2.1-2 3.6-2 2.6 0 4.6 2.1 4.6 4.7 0 4.1-3.3 7.7-8.2 11.3Z"
          fill={color}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      )}
      {suit === '♦' && (
        <path
          d="M12 2.4L19.6 12 12 21.6 4.4 12Z"
          fill={color}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      )}
      {suit === '♣' && (
        <path
          d="M12 2.6a3.9 3.9 0 0 0-3.9 3.9c0 1.1.4 2 1.1 2.7a3.8 3.8 0 0 0-5.4 3.5 3.9 3.9 0 0 0 3.9 3.9c1.4 0 2.6-.7 3.3-1.8-.1 1.9-.7 3.6-1.9 5h5.8c-1.2-1.4-1.8-3.1-1.9-5 .7 1.1 1.9 1.8 3.3 1.8a3.9 3.9 0 0 0 3.9-3.9 3.8 3.8 0 0 0-5.4-3.5c.7-.7 1.1-1.6 1.1-2.7A3.9 3.9 0 0 0 12 2.6Z"
          fill={color}
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      )}
    </g>
  );
}

function CourtJackPrinceSvg({
  suit,
  isUraj,
  accentHex,
}: {
  suit: Suit;
  isUraj: boolean;
  accentHex: string | null;
}) {
  const isRed = suit === '♥' || suit === '♦';
  const ink = '#191d24';
  const pipColor = isRed ? '#c82032' : '#181e28';
  const tunicMain = isRed
    ? isUraj
      ? '#942838'
      : '#c42434'
    : isUraj
      ? '#2b394e'
      : '#1a273e';
  const tunicTrim = isRed ? '#e3b34c' : '#d2b262';
  const hatBody = isRed ? '#a81e2d' : '#1f2b3f';
  const frameStroke = accentHex || '#e7cf96';

  return (
    <svg
      viewBox="0 0 84 98"
      className="w-full h-full"
      aria-hidden="true"
    >
      {/* Subtle ivory court card medallion backing */}
      <rect
        x="7"
        y="6"
        width="70"
        height="86"
        rx="10"
        fill="#f7f0df"
        fillOpacity="0.93"
        stroke={frameStroke}
        strokeWidth="2.2"
      />
      <rect
        x="11"
        y="10"
        width="62"
        height="78"
        rx="7"
        fill="none"
        stroke={pipColor}
        strokeOpacity="0.28"
        strokeWidth="1"
      />

      {/* Top-left & bottom-right suit pips (no text/rank letters) */}
      <SuitPipSvg suit={suit} x={13} y={13} size={14} color={pipColor} />
      <g transform="rotate(180 64.5 78.5)">
        <SuitPipSvg suit={suit} x={58} y={72} size={13} color={pipColor} />
      </g>

      {/* Classical court Jack (Knave) figure: three-quarter profile, flat limited colors */}
      {/* Shoulders & tunic */}
      <path
        d="M21 86 C22 69 30 62 42 62 C54 62 62 69 63 86 Z"
        fill={tunicMain}
        stroke={ink}
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      {/* Diagonal gold baldric */}
      <path
        d="M31 64 L54 86 L47 86 L26 67 Z"
        fill={tunicTrim}
        stroke={ink}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Crisp white pleated collar */}
      <path
        d="M32 58 L42 66 L52 58 L49 67 L42 70 L35 67 Z"
        fill="#faf6ea"
        stroke={ink}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />

      {/* Hair / pageboy silhouette */}
      <path
        d="M30 41 C28 48 29 56 33 59 L40 58 L40 37 Z"
        fill="#4f3524"
        stroke={ink}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M46 37 C51 40 54 47 52 56 L47 56 Z"
        fill="#4f3524"
        stroke={ink}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />

      {/* Neutral three-quarter face profile */}
      <path
        d="M33 38 C33 34 49 34 50 41 L51 46 L49 48 L50 51 C49 55 45 58 41 58 C36 58 33 53 33 46 Z"
        fill="#f2d2ad"
        stroke={ink}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      {/* Calm eye & neutral mouth */}
      <circle cx="43.5" cy="44" r="1.35" fill={ink} />
      <path d="M40.5 41.5 Q43.5 40.5 46 41.6" fill="none" stroke={ink} strokeWidth="1.2" strokeLinecap="round" />
      <line x1="41.5" y1="52.5" x2="46.5" y2="52.5" stroke={ink} strokeWidth="1.3" strokeLinecap="round" />

      {/* Traditional turned-brim Jack beret/cap with feather plume (never a crown) */}
      <path
        d="M27 39 C27 31 35 24 44 24 C51 24 55 29 54 35 L31 39 Z"
        fill={hatBody}
        stroke={ink}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M29 39 C35 35 45 34 53 36 L52 40 C44 38 35 39 29 41 Z"
        fill={tunicTrim}
        stroke={ink}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {/* Small cap feather */}
      <path
        d="M29 36 C23 31 22 25 27 21 C28 26 30 30 33 33 Z"
        fill="#f4efe2"
        stroke={ink}
        strokeWidth="1.3"
        strokeLinejoin="round"
      />

      {/* Suit emblem on tunic */}
      <SuitPipSvg suit={suit} x={43} y={71} size={11} color="#f7f0df" stroke={ink} strokeWidth={1.1} />
    </svg>
  );
}

export function RoleCardEffect({
  roleKind,
  suit,
  equippedItemId = null,
  effectKey,
}: RoleCardEffectViewProps) {
  const validCosmetic =
    equippedItemId && isCosmeticSlotItem(equippedItemId, 'role_card')
      ? findGachaItemById(equippedItemId)
      : null;
  const effectImgUrl = validCosmetic ? getEffectImageUrl(validCosmetic.artKey) : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [effectKey, effectImgUrl]);

  if (!validCosmetic) return null;

  const isBaseMotif = validCosmetic.id === 'rc_01';
  const accentHex = isBaseMotif ? null : validCosmetic.accentHex;
  const motionKind = validCosmetic.motionKind ?? 'default';
  const sizeClass =
    roleKind === 'mighty'
      ? 'w-[min(68px,18vw)] h-[min(68px,15dvh)] rounded-full'
      : 'w-[min(84px,20vw)] h-[min(98px,16dvh)] rounded-xl';

  return (
    <div
      key={effectKey}
      aria-hidden="true"
      data-testid="role-card-effect"
      data-role-kind={roleKind}
      data-suit={suit}
      data-equipped-id={validCosmetic?.id ?? 'default'}
      className={`role-card-effect-enter pointer-events-none select-none relative flex items-center justify-center ${sizeClass}`}
    >
      {/* Subtle optional cosmetic ring/corner accent (fixed bounds across all rarities) */}
      {accentHex && (
        <div
          className={`absolute inset-0 ${roleKind === 'mighty' ? 'rounded-full' : 'rounded-xl'}`}
          style={{
            boxShadow:
              motionKind === 'arc'
                ? `0 0 0 1.5px ${accentHex}aa, inset 0 0 0 1.5px ${accentHex}55`
                : `0 0 0 1.5px ${accentHex}99`,
            background: `radial-gradient(circle, ${accentHex}1e 0%, transparent 72%)`,
          }}
        />
      )}

      {roleKind === 'mighty' ? (
        <svg viewBox="0 0 64 64" className="w-[88%] h-[88%]" aria-hidden="true">
          <circle
            cx="32"
            cy="32"
            r="27"
            fill="#f7f0df"
            fillOpacity="0.92"
            stroke={accentHex || '#e7cf96'}
            strokeWidth="2.2"
          />
          <SuitPipSvg suit="♠" x={12} y={12} size={40} color="#161b22" />
        </svg>
      ) : (
        <CourtJackPrinceSvg
          suit={suit}
          isUraj={roleKind === 'uraj'}
          accentHex={accentHex}
        />
      )}
      {effectImgUrl && !imgFailed && (
        <img
          src={effectImgUrl}
          alt=""
          aria-hidden="true"
          onError={() => setImgFailed(true)}
          className="absolute -bottom-1 -right-1 w-6 h-6 rounded-md bg-[#12261e]/90 p-0.5 border border-[#e2bc63]/80 shadow-sm object-contain"
        />
      )}
    </div>
  );
}
