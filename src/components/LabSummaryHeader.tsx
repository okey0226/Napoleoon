import type { ReactNode } from 'react';

interface LabSummaryHeaderProps {
  whatLabel: string;
  whatText: string;
  resultHeadline: string;
  resultDetail: string;
  resultTone?: 'good' | 'warn' | 'neutral' | 'gold';
  resultExtra?: ReactNode;
  premiseItems: Array<{ label: string; value: string }>;
  testIdPrefix?: string;
}

const TONE_CLASSES: Record<NonNullable<LabSummaryHeaderProps['resultTone']>, string> = {
  good: 'text-[#83e3b4]',
  gold: 'text-[#f4d78e]',
  warn: 'text-[#fca5a5]',
  neutral: 'text-white',
};

export function LabSummaryHeader({
  whatLabel,
  whatText,
  resultHeadline,
  resultDetail,
  resultTone = 'gold',
  resultExtra,
  premiseItems,
  testIdPrefix = 'lab-summary',
}: LabSummaryHeaderProps) {
  return (
    <div
      data-testid={`${testIdPrefix}-header`}
      className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-px rounded-xl overflow-hidden border border-[#e1bc70]/35 bg-white/10"
    >
      {/* Zone 1: What is being calculated */}
      <div className="lg:col-span-4 p-3.5 sm:p-4 bg-[#071813] flex flex-col justify-between gap-1.5">
        <div className="text-[11px] font-bold tracking-wide text-[#e1bc70]">
          1. 何を計算しているか · {whatLabel}
        </div>
        <p className="text-xs text-[#d6e3dc] leading-relaxed">{whatText}</p>
      </div>

      {/* Zone 2: Primary computed outcome */}
      <div className="lg:col-span-4 p-3.5 sm:p-4 bg-[#092019] flex flex-col justify-between gap-1.5">
        <div className="text-[11px] font-bold tracking-wide text-[#83e3b4]">
          2. 現在の計算結果の要約
        </div>
        <div
          data-testid={`${testIdPrefix}-result`}
          className={`font-mono-num tabular-nums text-lg sm:text-xl font-bold leading-snug ${TONE_CLASSES[resultTone]}`}
        >
          {resultHeadline}
        </div>
        <p className="text-[11px] text-[#b8cbc0] leading-relaxed">{resultDetail}</p>
        {resultExtra && <div className="mt-1">{resultExtra}</div>}
      </div>

      {/* Zone 3: Current premise / input conditions */}
      <div className="lg:col-span-4 p-3.5 sm:p-4 bg-[#071813] flex flex-col justify-between gap-1.5">
        <div className="text-[11px] font-bold tracking-wide text-[#9cb5a9]">
          3. 現在の前提条件
        </div>
        <dl
          data-testid={`${testIdPrefix}-premises`}
          className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]"
        >
          {premiseItems.map(item => (
            <div key={item.label} className="min-w-0">
              <dt className="text-[#8da79a] truncate">{item.label}</dt>
              <dd className="font-mono-num tabular-nums font-bold text-white truncate">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
