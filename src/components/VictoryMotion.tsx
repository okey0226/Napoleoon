import { useEffect, useState } from 'react';
import { findGachaItemById, isCosmeticSlotItem } from '../utils/stampShop.ts';
import { getEffectImageUrl } from './effectImages.ts';

export const VICTORY_MOTION_DURATION_MS = 1800;

export interface VictoryMotionPayload {
  key: number;
  winnerName: string;
  suitLabel: string;
  solo: boolean;
  equippedVictoryMotionId: string | null;
}

export function VictoryMotion({
  payload,
  onSkip,
}: {
  payload: VictoryMotionPayload | null;
  onSkip: () => void;
}) {
  const item =
    payload?.equippedVictoryMotionId && isCosmeticSlotItem(payload.equippedVictoryMotionId, 'victory_motion')
      ? findGachaItemById(payload.equippedVictoryMotionId)
      : null;
  const effectImgUrl = item ? getEffectImageUrl(item.artKey) : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [payload?.key, effectImgUrl]);

  useEffect(() => {
    if (!payload) return;
    const timer = window.setTimeout(onSkip, VICTORY_MOTION_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [payload, onSkip]);

  if (!payload || !item) return null;
  const accent = item.accentHex || '#ffd978';
  const secondary = item.secondaryHex || '#14382c';
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <div
      key={payload.key}
      role="status"
      aria-live="polite"
      data-testid="victory-motion-overlay"
      className="pointer-events-none fixed top-[calc(3.5rem+var(--safe-top))] sm:top-[calc(4rem+var(--safe-top))] left-1/2 -translate-x-1/2 z-[58] w-[min(340px,90vw)]"
    >
      <div
        role="button"
        tabIndex={0}
        aria-label="勝利演出をスキップ"
        onClick={onSkip}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSkip();
          }
        }}
        className={`pointer-events-auto cursor-pointer relative rounded-xl border px-4 py-2.5 shadow-[0_12px_28px_rgba(0,0,0,0.55)] ${
          reducedMotion ? '' : 'animate-[fade-in_0.18s_ease-out]'
        }`}
        style={{
          borderColor: accent,
          background: `linear-gradient(120deg, ${secondary}f0 0%, #091d16f2 70%, ${accent}26 100%)`,
        }}
      >
        <div className="flex items-center gap-3">
          {effectImgUrl && !imgFailed ? (
            <img
              src={effectImgUrl}
              alt=""
              aria-hidden="true"
              onError={() => setImgFailed(true)}
              className="w-10 h-10 rounded-lg shrink-0 object-contain"
            />
          ) : (
            <span
              className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 text-sm font-bold"
              style={{ borderColor: `${accent}88`, color: accent, backgroundColor: 'rgba(8,22,17,0.85)' }}
            >
              ◆
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-bold text-white truncate">
              {payload.suitLabel}
              {payload.solo ? '（ひとり立ち）' : ''} 成功
            </div>
            <div className="text-xs font-semibold truncate" style={{ color: accent }}>
              {payload.winnerName}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
