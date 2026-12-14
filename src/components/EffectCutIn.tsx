import { useEffect } from 'react';
import { findGachaItemById } from '../utils/stampShop.ts';
import type { RoleCardVisualKind } from '../utils/rankedHelpers.ts';
import { resolveCardArtUrl, resolveEffectBannerUrl } from './cardSkins.ts';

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
    }
  | {
      kind: 'role_card';
      key: number;
      actorName: string;
      roleKind: RoleCardVisualKind;
      cardLabel: string;
      equippedItemId: string | null;
    };

export function EffectCutIn({
  payload,
  onSkip,
}: {
  payload: TableEffectCutInPayload | null;
  onSkip: () => void;
}) {
  useEffect(() => {
    if (!payload) return;
    const ms = payload.kind === 'role_card' ? 1300 : 1750;
    const timer = window.setTimeout(onSkip, ms);
    return () => window.clearTimeout(timer);
  }, [payload, onSkip]);

  if (!payload) return null;

  const item = payload.equippedItemId ? findGachaItemById(payload.equippedItemId) : null;
  const accent = item?.accentHex || (payload.kind === 'role_card' ? '#ffe078' : payload.kind === 'deputy_reveal' ? '#83e3b4' : '#70b8ff');
  const secondary = item?.secondaryHex || '#0f2035';
  const bannerUrl = resolveEffectBannerUrl(item?.artKey);
  const crestUrl = resolveCardArtUrl(item?.artKey);
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let badge = '';
  let title = '';
  let subtitle = '';
  if (payload.kind === 'bid_cutin') {
    badge = payload.bidNum === 20 ? 'SUPREME BID 20' : `HIGH BID ${payload.bidNum}+`;
    title = `${payload.bidNum}${payload.bidSuit}${payload.solo ? ' ひとり立ち' : ''} 宣言！`;
    subtitle = payload.actorName;
  } else if (payload.kind === 'deputy_reveal') {
    badge = 'DEPUTY REVEALED';
    title = `副官判明 — ${payload.callCardId}`;
    subtitle = `${payload.actorName} が副官として参戦`;
  } else {
    const roleNames: Record<RoleCardVisualKind, string> = {
      mighty: 'マイティ降臨',
      seij: '正J発動',
      uraj: '裏J発動',
    };
    badge = 'ROLE CARD';
    title = `${roleNames[payload.roleKind]}（${payload.cardLabel}）`;
    subtitle = payload.actorName;
  }

  return (
    <div
      key={payload.key}
      role="status"
      data-testid={`effect-cutin-${payload.kind}`}
      onClick={onSkip}
      className="pointer-events-auto fixed top-16 sm:top-20 left-1/2 -translate-x-1/2 z-[46] w-[min(360px,92vw)] cursor-pointer"
    >
      <div
        className={`relative rounded-xl border-2 overflow-hidden shadow-[0_14px_38px_rgba(0,0,0,0.7)] ${
          reducedMotion ? '' : 'animate-[fade-in_0.18s_ease-out]'
        }`}
        style={{
          borderColor: accent,
          background: `linear-gradient(115deg, ${secondary}f2 0%, #091813f2 65%, ${accent}33 100%)`,
        }}
      >
        {bannerUrl && (
          <img
            src={bannerUrl}
            alt=""
            className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none"
          />
        )}
        <div className="relative z-10 flex items-center gap-3 px-4 py-2.5 bg-black/35">
          {crestUrl ? (
            <img src={crestUrl} alt="" className="w-10 h-10 object-contain shrink-0 drop-shadow" />
          ) : (
            <span
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 font-display font-black text-base border"
              style={{ borderColor: `${accent}88`, color: accent, backgroundColor: 'rgba(10,24,18,0.8)' }}
            >
              {payload.kind === 'bid_cutin' ? payload.bidNum : payload.kind === 'deputy_reveal' ? '副' : '★'}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[9px] font-bold tracking-[0.18em] uppercase" style={{ color: accent }}>
              {badge}
            </div>
            <div className="text-sm sm:text-base font-black text-white truncate">{title}</div>
            <div className="text-[11px] text-[#d5e3db] truncate">{subtitle}</div>
          </div>
          <span className="text-[10px] text-white/60 shrink-0">タップで閉じる</span>
        </div>
      </div>
    </div>
  );
}
