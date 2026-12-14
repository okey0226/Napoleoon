import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Coins,
  Lock,
  Play,
  Plus,
  ShoppingBag,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  BANKARA_STAMPS,
  FREE_STAMP_IDS,
  findBankaraStamp,
  parseStampVariantId,
} from '../utils/rankedHelpers.ts';
import {
  GACHA_CATALOG,
  GACHA_CATEGORY_LABELS,
  GACHA_PULL_COST,
  GACHA_RARITY_LABELS,
  SHOP_STAMPS,
  STAMP_LOADOUT_MAX,
  STAMP_PRICE_POINTS,
  findGachaItemById,
  getGachaItemsByCategory,
  type CosmeticSlot,
  type GachaCatalogItem,
  type GachaCategory,
  type GachaRarity,
} from '../utils/stampShop.ts';
import { computeGachaProbabilities } from '../utils/gacha.ts';
import {
  createInitialStampWallet,
  isStampIdOwnedByWallet,
  type StampWallet,
} from '../utils/stampWallet.ts';
import { StampArtwork } from './stampImages.tsx';
import { PlayingCard } from './PlayingCard.tsx';
import { EffectCutIn, type TableEffectCutInPayload } from './EffectCutIn.tsx';
import { VictoryMotion, type VictoryMotionPayload } from './VictoryMotion.tsx';

export type ShopSubTab = 'shop' | 'gacha' | 'wardrobe';

interface ShopGachaPanelProps {
  activeTab: ShopSubTab;
  isSignedIn: boolean;
  wallet: StampWallet | null;
  guestLoadoutIds: string[];
  loadoutLocked: boolean;
  busy: boolean;
  onPurchaseStamp: (stampId: string) => Promise<void>;
  onUpdateLoadout: (nextIds: string[]) => Promise<void>;
  onPullGacha: () => Promise<GachaCatalogItem | null>;
  onEquipCosmetic: (slot: CosmeticSlot, itemId: string | null) => Promise<void>;
  onRequestSignIn?: () => void;
}

const RARITY_BADGE_STYLES: Record<GachaRarity, string> = {
  normal: 'border-white/25 bg-white/10 text-[#d7e5de]',
  rare: 'border-[#7ec8ff]/55 bg-[#12334d] text-[#9ed8ff]',
  jackpot: 'border-[#ffd466]/75 bg-[#3d290c] text-[#ffe58f]',
};

const COSMETIC_SLOTS: Array<{ slot: CosmeticSlot; label: string; shortLabel: string }> = [
  { slot: 'card_surface', label: 'トランプ絵柄（表面）', shortLabel: '表面' },
  { slot: 'card_back', label: 'カード裏面', shortLabel: '裏面' },
  { slot: 'victory_motion', label: '20宣言勝利モーション', shortLabel: '20勝' },
  { slot: 'bid_cutin', label: '17+宣言カットイン', shortLabel: '17+' },
  { slot: 'deputy_reveal', label: '副官判明演出', shortLabel: '副官' },
  { slot: 'role_card', label: 'マイティ・役J演出', shortLabel: '役J' },
];

export function ShopGachaPanel({
  activeTab,
  isSignedIn,
  wallet,
  guestLoadoutIds,
  loadoutLocked,
  busy,
  onPurchaseStamp,
  onUpdateLoadout,
  onPullGacha,
  onEquipCosmetic,
  onRequestSignIn,
}: ShopGachaPanelProps) {
  const effectiveWallet = useMemo(
    () =>
      wallet ?? {
        ...createInitialStampWallet('guest'),
        stampLoadoutIds: guestLoadoutIds,
      },
    [wallet, guestLoadoutIds],
  );

  const [stampFilter, setStampFilter] = useState<'all' | 'free' | 'owned' | 'unowned' | 'variants'>('all');
  const [confirmBuyStampId, setConfirmBuyStampId] = useState<string | null>(null);
  const [confirmGachaOpen, setConfirmGachaOpen] = useState(false);
  const [gachaResult, setGachaResult] = useState<GachaCatalogItem | null>(null);
  const [wardrobeSlot, setWardrobeSlot] = useState<CosmeticSlot>('card_surface');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [previewVictory, setPreviewVictory] = useState<VictoryMotionPayload | null>(null);
  const [previewCutin, setPreviewCutin] = useState<TableEffectCutInPayload | null>(null);

  const probabilities = useMemo(
    () => computeGachaProbabilities(effectiveWallet.ownedItemIds),
    [effectiveWallet.ownedItemIds],
  );

  const loadoutIds = isSignedIn ? effectiveWallet.stampLoadoutIds : guestLoadoutIds;

  const ownedVariantIds = useMemo(
    () =>
      effectiveWallet.ownedItemIds.filter(id => {
        const item = findGachaItemById(id);
        return item?.category === 'stamp_variant';
      }),
    [effectiveWallet.ownedItemIds],
  );

  const handleMoveSlot = async (idx: number, dir: -1 | 1) => {
    if (loadoutLocked || busy) return;
    const target = idx + dir;
    if (target < 0 || target >= loadoutIds.length) return;
    const next = [...loadoutIds];
    [next[idx], next[target]] = [next[target], next[idx]];
    setActionError(null);
    await onUpdateLoadout(next);
  };

  const handleRemoveSlot = async (idx: number) => {
    if (loadoutLocked || busy) return;
    const next = loadoutIds.filter((_, i) => i !== idx);
    setActionError(null);
    await onUpdateLoadout(next);
  };

  const handleAddToLoadout = async (stampOrVariantId: string) => {
    if (loadoutLocked || busy) return;
    setActionError(null);
    setActionNotice(null);
    if (loadoutIds.includes(stampOrVariantId)) {
      setActionError('このスタンプは既に装備枠に入っています。');
      return;
    }
    if (loadoutIds.length >= STAMP_LOADOUT_MAX) {
      setActionError('装備枠は最大4枠までです。不要な枠を外してから追加してください。');
      return;
    }
    if (!isSignedIn && !(FREE_STAMP_IDS as readonly string[]).includes(stampOrVariantId)) {
      setActionError('購入したスタンプの装備にはGoogleログインが必要です。');
      return;
    }
    await onUpdateLoadout([...loadoutIds, stampOrVariantId]);
    setActionNotice('装備枠に追加しました。');
  };

  const handleConfirmPurchase = async () => {
    if (!confirmBuyStampId || busy) return;
    setActionError(null);
    setActionNotice(null);
    try {
      await onPurchaseStamp(confirmBuyStampId);
      const st = findBankaraStamp(confirmBuyStampId);
      setActionNotice(`「${st?.text || confirmBuyStampId}」を購入しました！`);
      setConfirmBuyStampId(null);
    } catch {
      setActionError('購入に失敗しました。ポイント残高または通信状態をご確認ください。');
    }
  };

  const handleConfirmGacha = async () => {
    if (busy) return;
    setConfirmGachaOpen(false);
    setActionError(null);
    setActionNotice(null);
    try {
      const drawn = await onPullGacha();
      if (drawn) {
        setGachaResult(drawn);
      }
    } catch {
      setActionError('ガチャの実行に失敗しました。ポイント残高をご確認ください。');
    }
  };

  const handleQuickEquipDrawn = async (item: GachaCatalogItem) => {
    setActionError(null);
    if (item.category === 'stamp_variant') {
      await handleAddToLoadout(item.id);
      setGachaResult(null);
      return;
    }
    await onEquipCosmetic(item.category, item.id);
    setActionNotice(`「${item.name}」を装備しました！`);
    setGachaResult(null);
  };

  const getEquippedIdForSlot = (slot: CosmeticSlot): string | null => {
    switch (slot) {
      case 'card_surface':
        return effectiveWallet.equippedCardSurfaceId;
      case 'card_back':
        return effectiveWallet.equippedCardBackId;
      case 'victory_motion':
        return effectiveWallet.equippedVictoryMotionId;
      case 'bid_cutin':
        return effectiveWallet.equippedBidCutinId;
      case 'deputy_reveal':
        return effectiveWallet.equippedDeputyRevealId;
      case 'role_card':
        return effectiveWallet.equippedRoleCardEffectId;
    }
  };

  const triggerCosmeticPreview = (slot: CosmeticSlot, itemId: string | null) => {
    const key = Date.now();
    if (slot === 'victory_motion') {
      setPreviewVictory({
        key,
        winnerName: 'あなた（プレビュー）',
        suitLabel: '20♠',
        solo: false,
        equippedVictoryMotionId: itemId,
      });
    } else if (slot === 'bid_cutin') {
      setPreviewCutin({
        kind: 'bid_cutin',
        key,
        actorName: 'あなた（プレビュー）',
        bidNum: 18,
        bidSuit: '♠',
        solo: false,
        equippedItemId: itemId,
      });
    } else if (slot === 'deputy_reveal') {
      setPreviewCutin({
        kind: 'deputy_reveal',
        key,
        actorName: 'あなた（プレビュー）',
        callCardId: '♥A',
        equippedItemId: itemId,
      });
    } else if (slot === 'role_card') {
      setPreviewCutin({
        kind: 'role_card',
        key,
        actorName: 'あなた（プレビュー）',
        roleKind: 'mighty',
        cardLabel: '♠A',
        equippedItemId: itemId,
      });
    }
  };

  const confirmStamp = confirmBuyStampId ? findBankaraStamp(confirmBuyStampId) : null;

  return (
    <div className="space-y-5">
      {!isSignedIn && (
        <div className="p-4 rounded-xl border border-[#e1bc70]/45 bg-[#12261f] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[#dce7e1] leading-relaxed">
            <strong className="text-[#f4d78e] block mb-0.5">ゲスト利用中のご注意</strong>
            ポイントの獲得・保存、スタンプ購入（300pt）、ガチャ（100pt）はGoogleログイン後に保存されます。ゲスト時は初期挨拶4種をこのセッション内でのみ入れ替えできます。
          </div>
          {onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="btn-gold-cta min-h-[40px] px-4 py-2 rounded-lg text-xs font-extrabold text-[#0c2019] shrink-0 whitespace-nowrap cursor-pointer"
            >
              Googleログインへ
            </button>
          )}
        </div>
      )}

      {actionError && (
        <div role="alert" className="p-3 rounded-xl border border-[#ff9e82]/45 bg-[#2e1714] text-xs font-semibold text-[#ffb8a3]">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div role="status" className="p-3 rounded-xl border border-[#83e3b4]/45 bg-[#0e2e23] text-xs font-semibold text-[#9bf0c6]">
          {actionNotice}
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 1: STAMP SHOP & 4-SLOT LOADOUT                                */}
      {/* ================================================================ */}
      {activeTab === 'shop' && (
        <div className="space-y-5">
          {/* Active 4-slot loadout */}
          <section className="game-panel-surface p-5 rounded-2xl border border-[#e1bc70]/35 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-[#e1bc70]" />
                  対局スタンプ装備枠（最大4枠）
                </h3>
                <p className="text-[11px] text-[#9eb2a7] mt-0.5">
                  COM戦・レート戦・友人戦のすべてで、ここにセットした最大4個のスタンプだけを使用できます。
                </p>
              </div>
              {loadoutIds.length > 0 && !loadoutLocked && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void onUpdateLoadout([])}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-bold text-[#cbd8d1] cursor-pointer"
                >
                  全て外す
                </button>
              )}
            </div>

            {loadoutLocked && (
              <div className="p-3 rounded-xl border border-[#ff9e82]/40 bg-[#2c1916] text-xs text-[#ffc4b3] flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                <span>対局中断中（保存COM戦・オンライン戦中）は装備枠を変更できません。</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {Array.from({ length: STAMP_LOADOUT_MAX }, (_, idx) => {
                const stampId = loadoutIds[idx] ?? null;
                const stamp = stampId ? findBankaraStamp(stampId) : null;
                const parsed = stampId ? parseStampVariantId(stampId) : null;
                return (
                  <div
                    key={idx}
                    data-testid={`loadout-slot-${idx}`}
                    className={`p-3 rounded-xl border flex items-center justify-between gap-2 min-h-[68px] ${
                      stamp
                        ? 'border-[#e1bc70]/45 bg-[#081a15]/95'
                        : 'border-dashed border-white/15 bg-[#071510]/60'
                    }`}
                  >
                    {stamp && stampId ? (
                      <>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono-num text-[11px] font-bold text-[#e1bc70] w-4 shrink-0">
                            {idx + 1}
                          </span>
                          <StampArtwork stampId={stampId} size="sm" />
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-white truncate">{stamp.text}</div>
                            <div className="text-[10px] text-[#9eb2a7]">
                              {parsed?.variantIndex ? `ガチャ差分 v${parsed.variantIndex}` : stamp.isStarterFree ? '初期無料' : '通常版'}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label="上へ"
                            disabled={loadoutLocked || busy || idx === 0}
                            onClick={() => void handleMoveSlot(idx, -1)}
                            className="p-1.5 rounded border border-white/12 text-[#cbd8d1] hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="下へ"
                            disabled={loadoutLocked || busy || idx >= loadoutIds.length - 1}
                            onClick={() => void handleMoveSlot(idx, 1)}
                            className="p-1.5 rounded border border-white/12 text-[#cbd8d1] hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="外す"
                            disabled={loadoutLocked || busy}
                            onClick={() => void handleRemoveSlot(idx)}
                            className="p-1.5 rounded border border-[#ff9e82]/35 text-[#ff9e82] hover:bg-[#ff9e82]/15 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="w-full text-center text-xs text-[#6f867a]">
                        枠 {idx + 1}（空き）
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Stamp catalog */}
          <section className="game-panel-surface p-5 rounded-2xl border border-white/12 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-white">
                スタンプショップ（全25種 + ガチャ差分）
              </h3>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {(
                  [
                    ['all', `すべて(${BANKARA_STAMPS.length})`],
                    ['free', '初期無料(4)'],
                    ['owned', '所持中'],
                    ['unowned', '未購入'],
                    ['variants', `差分(${ownedVariantIds.length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStampFilter(key)}
                    className={`min-h-[32px] px-2.5 py-1 rounded-lg border font-bold transition-colors cursor-pointer ${
                      stampFilter === key
                        ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]'
                        : 'border-white/12 bg-white/5 text-[#b5c7bd] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {stampFilter === 'variants' ? (
              ownedVariantIds.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#9eb2a7]">
                  所持しているイラストスタンプ差分はまだありません（ポイントガチャから獲得できます）。
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {ownedVariantIds.map(vid => {
                    const item = findGachaItemById(vid);
                    if (!item) return null;
                    const equipped = loadoutIds.includes(vid);
                    return (
                      <div key={vid} className="p-3.5 rounded-xl border border-[#e1bc70]/35 bg-[#081a15] flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <StampArtwork stampId={vid} size="md" />
                          <div className="min-w-0">
                            <span className={`inline-block px-1.5 py-0.5 rounded border text-[9px] font-bold mb-1 ${RARITY_BADGE_STYLES[item.rarity]}`}>
                              {GACHA_RARITY_LABELS[item.rarity]}
                            </span>
                            <div className="text-xs font-bold text-white truncate">{item.name}</div>
                            <div className="text-[10px] text-[#9eb2a7] truncate">{item.description}</div>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={loadoutLocked || busy || equipped}
                          onClick={() => void handleAddToLoadout(vid)}
                          className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 cursor-pointer ${
                            equipped
                              ? 'border border-[#83e3b4]/40 bg-[#103328] text-[#83e3b4]'
                              : 'bg-[#e1bc70] text-[#0c2019] hover:bg-[#edd08b] disabled:opacity-45'
                          }`}
                        >
                          {equipped ? '装備中' : '枠に追加'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {SHOP_STAMPS.filter(entry => {
                  const owned = isStampIdOwnedByWallet(effectiveWallet, entry.stamp.id);
                  if (stampFilter === 'free') return entry.isStarterFree;
                  if (stampFilter === 'owned') return owned;
                  if (stampFilter === 'unowned') return !owned;
                  return true;
                }).map(entry => {
                  const { stamp, price, isStarterFree } = entry;
                  const owned = isStampIdOwnedByWallet(effectiveWallet, stamp.id);
                  const equipped = loadoutIds.includes(stamp.id);
                  const canAfford = isSignedIn && effectiveWallet.points >= price;
                  return (
                    <div
                      key={stamp.id}
                      data-testid={`shop-stamp-${stamp.id}`}
                      className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                        owned ? 'border-[#83e3b4]/30 bg-[#081a15]/95' : 'border-white/12 bg-[#071511]/85'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <StampArtwork stampId={stamp.id} size="md" />
                        <div className="min-w-0">
                          <div className="text-xs sm:text-sm font-bold text-white truncate">{stamp.text}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10px]">
                            {isStarterFree ? (
                              <span className="px-1.5 py-0.5 rounded bg-[#143d2f] text-[#83e3b4] font-bold">初期無料</span>
                            ) : owned ? (
                              <span className="px-1.5 py-0.5 rounded bg-[#143d2f] text-[#83e3b4] font-bold">購入済み</span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-[#2d2310] text-[#f4d78e] font-mono-num font-bold">
                                {price} pt
                              </span>
                            )}
                            {stamp.isTaunt && (
                              <span className="text-[#ffaf99]">煽り系</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {owned ? (
                          <button
                            type="button"
                            disabled={loadoutLocked || busy || equipped}
                            data-testid={`equip-stamp-${stamp.id}`}
                            onClick={() => void handleAddToLoadout(stamp.id)}
                            className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer ${
                              equipped
                                ? 'border border-[#83e3b4]/45 bg-[#0f3428] text-[#83e3b4]'
                                : 'border border-[#e1bc70]/50 bg-[#142d23] text-[#f4d78e] hover:bg-[#1b3d30] disabled:opacity-40'
                            }`}
                          >
                            {equipped ? (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                装備中
                              </>
                            ) : (
                              <>
                                <Plus className="w-3.5 h-3.5" />
                                枠に追加
                              </>
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={!isSignedIn || !canAfford || busy}
                            data-testid={`buy-stamp-${stamp.id}`}
                            onClick={() => setConfirmBuyStampId(stamp.id)}
                            className="btn-gold-cta min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-extrabold text-[#0c2019] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                          >
                            {!isSignedIn ? '要ログイン' : `${STAMP_PRICE_POINTS}pt購入`}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 2: POINT GACHA (310 ITEMS, NO DUPLICATES, NO PITY)           */}
      {/* ================================================================ */}
      {activeTab === 'gacha' && (
        <div className="space-y-5">
          <section className="game-panel-surface p-5 sm:p-6 rounded-2xl border border-[#e1bc70]/45 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-[#2d210d] border border-[#e1bc70]/45 text-[10px] font-bold text-[#f4d78e] mb-2">
                  <Sparkles className="w-3 h-3" />
                  重複排出なし・天井なし（単発専用）
                </div>
                <h3 className="font-display text-xl sm:text-2xl font-bold text-white">
                  ポイントガチャ（全{probabilities.totalCount}種）
                </h3>
                <p className="text-xs text-[#b5c7bd] mt-1 leading-relaxed">
                  1回 <strong className="text-[#f4d78e] font-mono-num">{GACHA_PULL_COST}pt</strong> で未所持の景品から1点排出されます。獲得済み景品は確率対象から除外され、残りの景品だけで合計100%になるよう自動再計算されます。
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#071813] border border-[#e1bc70]/35 text-right shrink-0">
                <div className="text-[10px] text-[#9eb2a7]">残り未獲得</div>
                <div className="font-mono-num text-2xl font-black text-[#f4d78e]">
                  {probabilities.remainingCount}
                  <span className="text-xs font-normal text-[#9eb2a7]"> / {probabilities.totalCount}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-white/10">
              <div className="text-xs text-[#dce7e1] flex items-center gap-2">
                <Coins className="w-4 h-4 text-[#f4d78e]" />
                <span>
                  所持ポイント: <strong className="font-mono-num text-base text-[#f4d78e]">{effectiveWallet.points} pt</strong>
                </span>
              </div>
              <button
                type="button"
                data-testid="gacha-pull-btn"
                disabled={!isSignedIn || busy || probabilities.isComplete || effectiveWallet.points < GACHA_PULL_COST}
                onClick={() => setConfirmGachaOpen(true)}
                className="btn-gold-cta min-h-[48px] px-7 py-2.5 rounded-xl text-sm font-extrabold text-[#0c2019] disabled:opacity-45 cursor-pointer whitespace-nowrap"
              >
                {probabilities.isComplete
                  ? '全310種コンプリート済み！'
                  : !isSignedIn
                    ? 'ログインしてガチャを引く'
                    : `1回引く（${GACHA_PULL_COST}pt）`}
              </button>
            </div>
          </section>

          {/* Live normalized probability disclosure table */}
          <section data-testid="gacha-odds-table" className="game-panel-surface p-5 rounded-2xl border border-white/12 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-white">現在のリアルタイム提供割合（合計100%）</h4>
              <span className="text-[11px] font-mono-num text-[#83e3b4]">
                所持 {probabilities.totalCount - probabilities.remainingCount} / {probabilities.totalCount}
              </span>
            </div>

            {/* Rarity row */}
            <div className="grid grid-cols-3 gap-2.5">
              {(['normal', 'rare', 'jackpot'] as const).map(r => {
                const info = probabilities.rarityRates[r];
                return (
                  <div key={r} className="p-3 rounded-xl bg-[#071813] border border-white/10 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${RARITY_BADGE_STYLES[r]}`}>
                      {GACHA_RARITY_LABELS[r]}
                    </span>
                    <div className="font-mono-num text-lg font-bold text-white mt-1.5">
                      {info.probabilityPct.toFixed(2)}%
                    </div>
                    <div className="text-[10px] font-mono-num text-[#9eb2a7]">
                      残 {info.remaining} / {info.total}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 7 Categories */}
            <div className="space-y-2 pt-2 border-t border-white/10">
              {(Object.keys(GACHA_CATEGORY_LABELS) as GachaCategory[]).map(cat => {
                const c = probabilities.categoryRates[cat];
                return (
                  <div
                    key={cat}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#071510]/90 border border-white/8 text-xs"
                  >
                    <span className="font-bold text-[#eef4ee] truncate">{GACHA_CATEGORY_LABELS[cat]}</span>
                    <div className="flex items-center gap-3 font-mono-num shrink-0">
                      <span className="text-[11px] text-[#9eb2a7]">
                        残 {c.remaining}/{c.total}
                      </span>
                      <span className="font-bold text-[#f4d78e] w-16 text-right">
                        {c.probabilityPct.toFixed(2)}%
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================ */}
      {/* TAB 3: COSMETIC WARDROBE (6 EQUIPMENT CATEGORIES)                */}
      {/* ================================================================ */}
      {activeTab === 'wardrobe' && (
        <div className="space-y-5">
          {/* Sub-tabs */}
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 p-1.5 rounded-xl bg-[#061511] border border-white/12">
            {COSMETIC_SLOTS.map(s => (
              <button
                key={s.slot}
                type="button"
                onClick={() => setWardrobeSlot(s.slot)}
                className={`min-h-[38px] px-2 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  wardrobeSlot === s.slot
                    ? 'bg-[#e1bc70] text-[#0c2019]'
                    : 'text-[#b5c7bd] hover:text-white hover:bg-white/5'
                }`}
              >
                {s.shortLabel}
              </button>
            ))}
          </div>

          {/* Interactive preview stage */}
          <section className="game-panel-surface p-5 rounded-2xl border border-[#e1bc70]/35 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <h4 className="text-sm font-bold text-white">
                {COSMETIC_SLOTS.find(s => s.slot === wardrobeSlot)?.label} のプレビュー
              </h4>
              <p className="text-xs text-[#9eb2a7] mt-1">
                装備中の演出:{' '}
                <strong className="text-[#f4d78e]">
                  {(() => {
                    const eq = getEquippedIdForSlot(wardrobeSlot);
                    return eq ? (findGachaItemById(eq)?.name || eq) : '標準（デフォルト）';
                  })()}
                </strong>
              </p>
            </div>

            {wardrobeSlot === 'card_surface' ? (
              <div className="flex items-center gap-3 shrink-0">
                <PlayingCard card={{ suit: '♠', rank: 'A' }} size="lg" />
                <PlayingCard card={{ suit: '♥', rank: 'J' }} size="lg" />
              </div>
            ) : wardrobeSlot === 'card_back' ? (
              <div className="flex items-center gap-3 shrink-0">
                <PlayingCard card={{ suit: '♠', rank: 'A' }} faceDown size="lg" />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => triggerCosmeticPreview(wardrobeSlot, getEquippedIdForSlot(wardrobeSlot))}
                className="btn-gold-cta min-h-[42px] px-4 py-2 rounded-xl text-xs font-extrabold text-[#0c2019] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                現在の演出を再生
              </button>
            )}
          </section>

          {/* Items list for selected slot */}
          {(() => {
            const allSlotItems = getGachaItemsByCategory(wardrobeSlot);
            const ownedItems = allSlotItems.filter(it => effectiveWallet.ownedItemIds.includes(it.id));
            const equippedId = getEquippedIdForSlot(wardrobeSlot);
            return (
              <section className="game-panel-surface p-5 rounded-2xl border border-white/12 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-white">
                    所持中 {ownedItems.length} / {allSlotItems.length} 種
                  </span>
                  {equippedId !== null && (
                    <button
                      type="button"
                      disabled={busy || !isSignedIn}
                      onClick={() => void onEquipCosmetic(wardrobeSlot, null)}
                      className="text-xs font-bold text-[#ff9e82] hover:underline cursor-pointer"
                    >
                      標準へ戻す
                    </button>
                  )}
                </div>

                {ownedItems.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#9eb2a7]">
                    このカテゴリのアイテムはまだ所持していません（ポイントガチャから獲得できます）。
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {ownedItems.map(item => {
                      const isEq = equippedId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                            isEq ? 'border-[#e1bc70] bg-[#122e24]' : 'border-white/12 bg-[#071612]'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            {wardrobeSlot === 'card_surface' && (
                              <PlayingCard card={{ suit: '♠', rank: 'A' }} size="sm" surfaceSkinOverride={item.id} />
                            )}
                            {wardrobeSlot === 'card_back' && (
                              <PlayingCard card={{ suit: '♠', rank: 'A' }} faceDown size="sm" backSkinOverride={item.id} />
                            )}
                            <div className="min-w-0">
                              <span className={`inline-block px-1.5 py-0.5 rounded border text-[9px] font-bold mb-1 ${RARITY_BADGE_STYLES[item.rarity]}`}>
                                {GACHA_RARITY_LABELS[item.rarity]}
                              </span>
                              <div className="text-xs font-bold text-white truncate">{item.name}</div>
                              <div className="text-[10px] text-[#9eb2a7] line-clamp-2">{item.description}</div>
                            </div>
                          </div>
                          <div className="flex flex-col gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy || isEq || !isSignedIn}
                              data-testid={`equip-item-${item.id}`}
                              onClick={() => void onEquipCosmetic(wardrobeSlot, item.id)}
                              className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                                isEq
                                  ? 'bg-[#83e3b4] text-[#072017]'
                                  : 'bg-[#e1bc70] text-[#0c2019] hover:bg-[#edd08b] disabled:opacity-45'
                              }`}
                            >
                              {isEq ? '装備中' : '装備'}
                            </button>
                            {wardrobeSlot !== 'card_surface' && wardrobeSlot !== 'card_back' && (
                              <button
                                type="button"
                                onClick={() => triggerCosmeticPreview(wardrobeSlot, item.id)}
                                className="min-h-[28px] px-2 py-0.5 rounded border border-white/15 text-[10px] font-bold text-[#d2e0d9] hover:text-white cursor-pointer"
                              >
                                試写
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })()}
        </div>
      )}

      {/* Purchase Confirmation Modal */}
      {confirmStamp && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setConfirmBuyStampId(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-[#e1bc70]/50 bg-[#0b231c] p-5 text-center space-y-4 shadow-2xl"
          >
            <h4 className="font-display text-lg font-bold text-white">スタンプを購入</h4>
            <div className="flex flex-col items-center gap-2">
              <StampArtwork stampId={confirmStamp.id} size="hero" />
              <div className="text-base font-extrabold text-[#f4d78e]">{confirmStamp.text}</div>
            </div>
            <p className="text-xs text-[#dce7e1]">
              <strong className="font-mono-num text-[#f4d78e]">{STAMP_PRICE_POINTS} pt</strong> を消費して購入しますか？
              <br />
              （購入後残高: {Math.max(0, effectiveWallet.points - STAMP_PRICE_POINTS)} pt）
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmBuyStampId(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-white/20 text-xs font-bold text-[#cbd8d1] cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="confirm-purchase-btn"
                disabled={busy}
                onClick={() => void handleConfirmPurchase()}
                className="btn-gold-cta min-h-[42px] px-5 py-2 rounded-xl text-xs font-extrabold text-[#0c2019] cursor-pointer"
              >
                {busy ? '処理中...' : '購入する'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gacha Confirmation Modal */}
      {confirmGachaOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setConfirmGachaOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-[#e1bc70]/50 bg-[#0b231c] p-5 text-center space-y-4 shadow-2xl"
          >
            <h4 className="font-display text-lg font-bold text-white">ポイントガチャを実行</h4>
            <p className="text-xs text-[#dce7e1] leading-relaxed">
              <strong className="font-mono-num text-[#f4d78e]">{GACHA_PULL_COST} pt</strong> を消費して1回引きますか？
              <br />
              重複排出なし（残り {probabilities.remainingCount} / {GACHA_CATALOG.length} 種）
            </p>
            <div className="flex gap-2 justify-center">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmGachaOpen(false)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-white/20 text-xs font-bold text-[#cbd8d1] cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="confirm-gacha-btn"
                disabled={busy}
                onClick={() => void handleConfirmGacha()}
                className="btn-gold-cta min-h-[42px] px-5 py-2 rounded-xl text-xs font-extrabold text-[#0c2019] cursor-pointer"
              >
                {busy ? '抽選中...' : '1回引く（100pt）'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gacha Result Modal */}
      {gachaResult && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="gacha-result-modal"
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setGachaResult(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border-2 border-[#e1bc70] bg-[#0b231c] p-6 text-center space-y-4 shadow-[0_24px_60px_rgba(0,0,0,0.85)]"
          >
            <span className={`inline-block px-2.5 py-0.5 rounded border text-xs font-bold ${RARITY_BADGE_STYLES[gachaResult.rarity]}`}>
              {GACHA_RARITY_LABELS[gachaResult.rarity]} · {GACHA_CATEGORY_LABELS[gachaResult.category]}
            </span>

            <div className="flex justify-center py-2">
              {gachaResult.category === 'stamp_variant' ? (
                <StampArtwork stampId={gachaResult.id} size="hero" />
              ) : gachaResult.category === 'card_surface' ? (
                <PlayingCard card={{ suit: '♠', rank: 'A' }} size="lg" surfaceSkinOverride={gachaResult.id} />
              ) : gachaResult.category === 'card_back' ? (
                <PlayingCard card={{ suit: '♠', rank: 'A' }} faceDown size="lg" backSkinOverride={gachaResult.id} />
              ) : (
                <div
                  className="w-24 h-24 rounded-2xl border-2 flex items-center justify-center font-display text-2xl font-black text-white shadow-lg"
                  style={{
                    borderColor: gachaResult.accentHex,
                    background: `radial-gradient(circle, ${gachaResult.accentHex}44, ${gachaResult.secondaryHex})`,
                  }}
                >
                  ★
                </div>
              )}
            </div>

            <div>
              <h4 className="font-display text-lg font-bold text-white">{gachaResult.name}</h4>
              <p className="text-xs text-[#b5c7bd] mt-1 leading-relaxed">{gachaResult.description}</p>
            </div>

            <div className="flex gap-2 justify-center pt-1">
              <button
                type="button"
                onClick={() => setGachaResult(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-white/20 text-xs font-bold text-[#cbd8d1] cursor-pointer"
              >
                閉じる
              </button>
              <button
                type="button"
                onClick={() => void handleQuickEquipDrawn(gachaResult)}
                className="btn-gold-cta min-h-[42px] px-5 py-2 rounded-xl text-xs font-extrabold text-[#0c2019] cursor-pointer"
              >
                {gachaResult.category === 'stamp_variant' ? '枠に追加' : '今すぐ装備'}
              </button>
            </div>
          </div>
        </div>
      )}

      <VictoryMotion payload={previewVictory} onSkip={() => setPreviewVictory(null)} />
      <EffectCutIn payload={previewCutin} onSkip={() => setPreviewCutin(null)} />
    </div>
  );
}
