import { useState } from 'react';
import { ArrowLeft, Coins, LogIn } from 'lucide-react';
import type { CosmeticSlot, GachaCatalogItem } from '../utils/stampShop.ts';
import type { StampWallet } from '../utils/stampWallet.ts';
import { ShopGachaPanel } from './ShopGachaPanel.tsx';
import salonBackdrop from '../assets/images/title_salon_backdrop_1795258754146.jpg';

interface GachaViewProps {
  isSignedIn: boolean;
  wallet: StampWallet | null;
  guestLoadoutIds: string[];
  loadoutLocked: boolean;
  busy: boolean;
  onUpdateLoadout: (nextIds: string[]) => Promise<void>;
  onPullGacha: () => Promise<GachaCatalogItem | null>;
  onEquipCosmetic: (slot: CosmeticSlot, itemId: string | null) => Promise<void>;
  onRequestSignIn: () => void;
  onBack: () => void;
}

export function GachaView({
  isSignedIn,
  wallet,
  guestLoadoutIds,
  loadoutLocked,
  busy,
  onUpdateLoadout,
  onPullGacha,
  onEquipCosmetic,
  onRequestSignIn,
  onBack,
}: GachaViewProps) {
  const [bgFailed, setBgFailed] = useState(false);

  return (
    <div className="relative min-h-[100dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] overflow-x-hidden" data-testid="gacha-view">
      {/* Ambient salon backdrop */}
      <div className="fixed inset-0 -z-10 pointer-events-none">
        {!bgFailed && (
          <img
            src={salonBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="w-full h-full object-cover opacity-30 scale-105"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 50% 18%, rgba(16, 48, 39, 0.72) 0%, rgba(7, 21, 17, 0.94) 68%, rgba(4, 13, 10, 0.98) 100%)',
          }}
        />
      </div>

      {/* Top HUD bar */}
      <header className="sticky top-0 z-20 pt-[var(--safe-top)] border-b border-[#e1bc70]/15 bg-[#061511]/85 backdrop-blur-md">
        <div className="max-w-3xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            data-testid="gacha-back-btn"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-2 text-sm font-bold text-[#d2e0d9] hover:text-[#f4d78e] transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            ロビーへ戻る
          </button>

          {isSignedIn ? (
            <div
              data-testid="gacha-wallet-points-badge"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[#e1bc70]/50 bg-[#0b231c] text-xs font-bold text-[#f4d78e] shadow"
            >
              <Coins className="w-4 h-4 text-[#e1bc70]" />
              <span className="font-mono-num text-base font-black">{wallet?.points ?? 0}</span>
              <span>pt</span>
            </div>
          ) : (
            <button
              type="button"
              data-testid="gacha-header-login-btn"
              onClick={onRequestSignIn}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#e1bc70]/45 bg-[#12261f] hover:bg-[#19352b] text-xs font-bold text-[#f4d78e] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              Googleログインへ
            </button>
          )}
        </div>
      </header>

      <main className="px-4 sm:px-8 py-6 max-w-3xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
            ガチャ・スタンプ・演出
          </h1>
        </div>

        <ShopGachaPanel
          activeTab="gacha"
          layout="page"
          isSignedIn={isSignedIn}
          wallet={wallet}
          guestLoadoutIds={guestLoadoutIds}
          loadoutLocked={loadoutLocked}
          busy={busy}
          onUpdateLoadout={onUpdateLoadout}
          onPullGacha={onPullGacha}
          onEquipCosmetic={onEquipCosmetic}
          onRequestSignIn={onRequestSignIn}
        />
      </main>
    </div>
  );
}
