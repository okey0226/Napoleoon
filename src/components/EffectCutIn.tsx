import { useEffect } from 'react';
import { findGachaItemById } from '../utils/stampShop.ts';
import type { RoleCardVisualKind } from '../utils/rankedHelpers.ts';

export const EFFECT_CUTIN_DURATION_MS = 1150;
export const ROLE_CARD_EFFECT_DURATION_MS = 750;

export type TableEffectCutInPayload =
  | {
      kind: 'bid_cutin';
      key: number;
      actorName: string;
      bidNum: number;
      bidSuit: string;
      solo: boolean;
      equippedItemId: string | null;
    }
  | {
      kind: 'deputy_reveal';
      key: number;
      actorName: string;
      callCardId: string;
      equippedItemId: string | null;
    };

export interface RoleCardEffectPayload {
  key: number;
  cardId: string;
  roleKind: RoleCardVisualKind;
  cardLabel: string;
  equippedItemId: string | null;
}

export function EffectCutIn({
  payload,
  onSkip,
}: {
  payload: TableEffectCutInPayload | null;
  onSkip: () => void;
}) {
  useEffect(() => {
    if (!payload) return;
    const timer = window.setTimeout(onSkip, EFFECT_CUTIN_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [payload, onSkip]);

  if (!payload) return null;

  const item = payload.equippedItemId ? findGachaItemById(payload.equippedItemId) : null;
  const accent = item?.accentHex || (payload.kind === 'deputy_reveal' ? '#83e3b4' : '#70b8ff');
  const secondary = item?.secondaryHex || '#0f2035';
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const isTwin = item?.motionKind === 'twin';
  const badgeMark = payload.kind === 'bid_cutin' ? String(payload.bidNum) : '副';
  const title =
    payload.kind === 'bid_cutin'
      ? `${payload.bidNum}${payload.bidSuit}${payload.solo ? ' ひとり立ち' : ''}`
      : `副官 ${payload.actorName} (${payload.callCardId})`;
  const subtitle = payload.kind === 'bid_cutin' ? payload.actorName : '指名札が公開されました';

  return (
    <div
      key={payload.key}
      role="status"
      aria-live="polite"
      data-testid={`effect-cutin-${payload.kind}`}
      className="pointer-events-none fixed top-14 sm:top-16 left-1/2 -translate-x-1/2 z-[46] w-[min(320px,88vw)]"
    >
      <div
        className={`relative rounded-xl overflow-hidden shadow-[0_10px_24px_rgba(0,0,0,0.55)] ${
          isTwin ? 'border-y-2 border-x' : 'border'
        } ${reducedMotion ? '' : 'animate-[fade-in_0.16s_ease-out]'}`}
        style={{
          borderColor: accent,
          background: `linear-gradient(115deg, ${secondary}ee 0%, #091813f0 68%, ${accent}24 100%)`,
        }}
      >
        <div className="flex items-center gap-2.5 px-3.5 py-2">
          <span
            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 font-display font-bold text-sm border"
            style={{ borderColor: `${accent}88`, color: accent, backgroundColor: 'rgba(10,24,18,0.82)' }}
          >
            {badgeMark}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold text-white truncate">{title}</div>
            <div className="text-[11px] text-[#c7d7cf] truncate">{subtitle}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

const ROLE_CARD_LABELS: Record<RoleCardVisualKind, string> = {
  mighty: 'マイティ',
  seij: '正J',
  uraj: '裏J',
};

export function RoleCardEffectOverlay({ payload }: { payload: RoleCardEffectPayload }) {
  const item = payload.equippedItemId ? findGachaItemById(payload.equippedItemId) : null;
  const accent = item?.accentHex || '#ffe078';
  const label = `${ROLE_CARD_LABELS[payload.roleKind]} ${payload.cardLabel}`;

  return (
    <div
      key={payload.key}
      role="status"
      aria-live="polite"
      data-testid="effect-cutin-role_card"
      className="pointer-events-none absolute -inset-2.5 z-30 rounded-xl flex items-end justify-center"
      style={{
        boxShadow: `0 0 0 2px ${accent}cc, 0 0 14px ${accent}80`,
        background: `radial-gradient(circle, ${accent}22 0%, transparent 72%)`,
      }}
    >
      <span
        className="translate-y-2 px-1.5 py-[2px] rounded bg-[#071813]/95 border text-[9px] font-bold whitespace-nowrap shadow"
        style={{ borderColor: accent, color: accent }}
      >
        {label}
      </span>
    </div>
  );
}
