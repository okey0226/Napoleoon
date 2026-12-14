import { useEffect } from 'react';
import { findGachaItemById } from '../utils/stampShop.ts';
import { resolveCardArtUrl, resolveEffectBannerUrl } from './cardSkins.ts';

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
  useEffect(() => {
    if (!payload) return;
    const timer = window.setTimeout(onSkip, 2600);
    return () => window.clearTimeout(timer);
  }, [payload, onSkip]);

  if (!payload) return null;

  const item = payload.equippedVictoryMotionId ? findGachaItemById(payload.equippedVictoryMotionId) : null;
  const accent = item?.accentHex || '#ffd978';
  const secondary = item?.secondaryHex || '#6b1824';
  const bannerUrl = resolveEffectBannerUrl(item?.artKey) || resolveEffectBannerUrl('banner_1');
  const crestUrl = resolveCardArtUrl('crest_crown');
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <div
      key={payload.key}
      role="status"
      data-testid="victory-motion-overlay"
      onClick={onSkip}
      className="fixed inset-0 z-[58] flex items-center justify-center p-4 bg-black/55 backdrop-blur-[2px] cursor-pointer"
    >
      <div
        className={`relative w-full max-w-md rounded-2xl border-2 overflow-hidden shadow-[0_20px_60px_rgba(0,0,0,0.75)] ${
          reducedMotion ? '' : 'animate-[fade-in_0.25s_ease-out]'
        }`}
        style={{
          borderColor: accent,
          background: `radial-gradient(circle at 50% 25%, ${accent}33, ${secondary}ee 72%)`,
        }}
      >
        {bannerUrl && (
          <img
            src={bannerUrl}
            alt=""
            className="absolute inset-0 w-full h-full object-cover opacity-55 pointer-events-none"
          />
        )}
        <div className="relative z-10 px-6 py-7 text-center bg-gradient-to-b from-black/35 via-black/45 to-black/75">
          {crestUrl && (
            <img
              src={crestUrl}
              alt=""
              className={`w-16 h-16 mx-auto mb-2 object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.75)] ${
                reducedMotion ? '' : 'animate-bounce'
              }`}
            />
          )}
          <div
            className="inline-block px-3 py-1 rounded-full text-[11px] font-bold tracking-[0.2em] uppercase border mb-2"
            style={{ color: accent, borderColor: `${accent}88`, backgroundColor: 'rgba(10,20,16,0.78)' }}
          >
            20 DECLARATION VICTORY
          </div>
          <h3 className="font-display text-2xl sm:text-3xl font-black text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]">
            全絵札制覇 20宣言達成！
          </h3>
          <p className="mt-1.5 text-sm font-bold" style={{ color: accent }}>
            {payload.winnerName}（{payload.suitLabel}・{payload.solo ? 'ひとり立ち' : '通常'}）
          </p>
          {item && (
            <p className="mt-2 text-[11px] text-[#e5efe8]/85">
              演出：{item.name}
            </p>
          )}
          <p className="mt-3 text-[10px] text-[#c7d6cd]/75">タップでスキップ</p>
        </div>
      </div>
    </div>
  );
}
