import type { Card } from '../game/constants.ts';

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
}: PlayingCardProps) {
  const isRed = card.suit === '♥' || card.suit === '♦';
  const colorClass = isRed ? 'text-[#c6453f]' : 'text-[#19251f]';
  const sizeClass = SIZE_CLASSES[size];
  const idxClass = INDEX_CLASSES[size];

  if (faceDown) {
    return (
      <div
        className={`relative select-none card-back-pattern shadow-md ${sizeClass} ${className}`}
        aria-hidden="true"
      />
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
    : 'border-[#e2e5df]/90';

  const content = (
    <>
      <span className={`absolute font-extrabold leading-none tracking-tight ${colorClass} ${idxClass.rank}`}>
        {card.rank}
      </span>
      <span className={`absolute leading-none ${colorClass} ${idxClass.suit}`}>
        {card.suit}
      </span>
      {protectedCard && (
        <span className="absolute top-1 right-1 text-[9px] font-bold text-[#9c6f18]" title="保護札">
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
        className={`relative select-none bg-[#fbfaf6] border text-left ${sizeClass} ${selectedRing} ${interactiveClasses} ${className}`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      className={`relative select-none bg-[#fbfaf6] border ${sizeClass} ${selectedRing} ${interactiveClasses} ${className}`}
    >
      {content}
    </div>
  );
}

