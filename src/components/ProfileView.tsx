import { useEffect, useState } from 'react';
import { ArrowLeft, Bell, BellOff, Coins, LogOut, Mail, Send, ShoppingBag, Smartphone, Sparkles, Trophy, UserCheck, Wand2 } from 'lucide-react';
import type { UserProfile } from '../types/app.ts';
import type { CosmeticSlot, GachaCatalogItem } from '../utils/stampShop.ts';
import type { StampWallet } from '../utils/stampWallet.ts';
import {
  getNotificationPermission,
  isPushSupported,
  type NotificationSettingsState,
} from '../utils/pushNotifications.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { ShopGachaPanel } from './ShopGachaPanel.tsx';
import {
  ensureUserProfile,
  signInWithGoogle,
  signOutGoogle,
  updateUserProfileInfo,
} from '../firebase.ts';
import salonBackdrop from '../assets/images/title_salon_backdrop_1795258754146.jpg';

export type ProfileSubTab = 'account' | 'shop' | 'gacha' | 'wardrobe';

interface ProfileViewProps {
  profile: UserProfile | null;
  authLoading: boolean;
  initialTab?: ProfileSubTab;
  wallet: StampWallet | null;
  guestLoadoutIds: string[];
  loadoutLocked: boolean;
  walletBusy: boolean;
  onUpdateLoadout: (nextIds: string[]) => Promise<void>;
  onPullGacha: () => Promise<GachaCatalogItem | null>;
  onEquipCosmetic: (slot: CosmeticSlot, itemId: string | null) => Promise<void>;
  notificationSettings: NotificationSettingsState | null;
  notificationBusy: boolean;
  onEnablePush: () => void;
  onDisablePush: () => void;
  onToggleEmailNotify: (enabled: boolean) => void;
  onTestPush: () => void;
  onAuthSuccess: (profile: UserProfile) => void;
  onProfileUpdate: (profile: UserProfile) => void;
  onLogout: () => void;
  onBack: () => void;
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.1A12 12 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29V6.61H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4.01-3.1z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4.01 3.1c.94-2.84 3.59-4.95 6.71-4.95z"
      />
    </svg>
  );
}

export function ProfileView({
  profile,
  authLoading,
  initialTab = 'account',
  wallet,
  guestLoadoutIds,
  loadoutLocked,
  walletBusy,
  onUpdateLoadout,
  onPullGacha,
  onEquipCosmetic,
  notificationSettings,
  notificationBusy,
  onEnablePush,
  onDisablePush,
  onToggleEmailNotify,
  onTestPush,
  onAuthSuccess,
  onProfileUpdate,
  onLogout,
  onBack,
}: ProfileViewProps) {
  const [subTab, setSubTab] = useState<ProfileSubTab>(initialTab);
  const [displayName, setDisplayName] = useState(profile?.id || '');
  const [dorm, setDorm] = useState(profile?.dorm || '');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [bgFailed, setBgFailed] = useState(false);

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setDisplayName(profile?.id || '');
    setDorm(profile?.dorm || '');
  }, [profile]);

  const handleGoogleLogin = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const user = await signInWithGoogle();
      const loaded = await ensureUserProfile(user);
      onAuthSuccess(loaded);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('ログインがキャンセルされました。');
      } else if (code === 'auth/popup-blocked') {
        setError('ポップアップがブロックされました。');
      } else {
        setError('ログインに失敗しました。');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await signOutGoogle();
      onLogout();
    } catch {
      setError('ログアウトに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setError('プレイヤー名を入力してください');
      return;
    }
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const updated = await updateUserProfileInfo(profile.internalUserId, profile, {
        displayName: trimmedName,
        dorm: dorm.trim(),
      });
      onProfileUpdate(updated);
      setNotice('保存しました。');
    } catch {
      setError('更新に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative min-h-[100dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] overflow-x-hidden">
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
        <div className="max-w-2xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-2 text-sm font-bold text-[#d2e0d9] hover:text-[#f4d78e] transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            ロビーへ戻る
          </button>

          {profile && (
            <button
              type="button"
              disabled={busy}
              onClick={handleLogout}
              className="min-h-[44px] inline-flex items-center gap-1.5 text-xs font-bold text-[#ff9e82] hover:text-white transition-colors disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              ログアウト
            </button>
          )}
        </div>
      </header>

      <main className="px-4 sm:px-8 py-7 max-w-2xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">
            {subTab === 'account'
              ? profile ? 'プロフィール' : 'Googleログイン'
              : subTab === 'shop'
                ? 'スタンプ・装備枠'
                : subTab === 'gacha'
                  ? 'ポイントガチャ'
                  : '演出・カード装備'}
          </h1>
          <div
            data-testid="wallet-points-badge"
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-[#e1bc70]/50 bg-[#0b231c] text-xs font-bold text-[#f4d78e] shadow"
          >
            <Coins className="w-4 h-4 text-[#e1bc70]" />
            <span className="font-mono-num text-base font-black">{profile ? (wallet?.points ?? 0) : 0}</span>
            <span>pt</span>
          </div>
        </div>

        {/* Sub-tab navigation */}
        <div
          role="tablist"
          aria-label="メニュー切り替え"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#061511] border border-[#e1bc70]/25"
        >
          <button
            type="button"
            role="tab"
            data-testid="tab-account"
            aria-selected={subTab === 'account'}
            onClick={() => setSubTab('account')}
            className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              subTab === 'account' ? 'bg-[#e1bc70] text-[#0c2019]' : 'text-[#b5c7bd] hover:text-white'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            アカウント
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tab-shop"
            aria-selected={subTab === 'shop'}
            onClick={() => setSubTab('shop')}
            className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              subTab === 'shop' ? 'bg-[#e1bc70] text-[#0c2019]' : 'text-[#b5c7bd] hover:text-white'
            }`}
          >
            <ShoppingBag className="w-3.5 h-3.5" />
            スタンプ・枠
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tab-gacha"
            aria-selected={subTab === 'gacha'}
            onClick={() => setSubTab('gacha')}
            className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              subTab === 'gacha' ? 'bg-[#e1bc70] text-[#0c2019]' : 'text-[#b5c7bd] hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            ガチャ
          </button>
          <button
            type="button"
            role="tab"
            data-testid="tab-wardrobe"
            aria-selected={subTab === 'wardrobe'}
            onClick={() => setSubTab('wardrobe')}
            className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              subTab === 'wardrobe' ? 'bg-[#e1bc70] text-[#0c2019]' : 'text-[#b5c7bd] hover:text-white'
            }`}
          >
            <Wand2 className="w-3.5 h-3.5" />
            演出・札装備
          </button>
        </div>

        {subTab !== 'account' ? (
          <ShopGachaPanel
            activeTab={subTab}
            isSignedIn={Boolean(profile)}
            wallet={wallet}
            guestLoadoutIds={guestLoadoutIds}
            loadoutLocked={loadoutLocked}
            busy={walletBusy}
            onUpdateLoadout={onUpdateLoadout}
            onPullGacha={onPullGacha}
            onEquipCosmetic={onEquipCosmetic}
            onOpenGacha={() => setSubTab('gacha')}
            onRequestSignIn={() => setSubTab('account')}
          />
        ) : authLoading ? (
          <section className="game-panel-surface p-8 rounded-2xl border border-[#e1bc70]/20 text-center text-sm text-[#a7bab0]">
            確認中...
          </section>
        ) : profile ? (
          <div className="space-y-5">
            {/* Player Card */}
            <section className="game-panel-surface relative overflow-hidden p-6 rounded-2xl border border-[#e1bc70]/40">
              <div className="relative flex flex-wrap items-center justify-between gap-4 mb-5">
                <div className="flex items-center gap-3.5 min-w-0">
                  {profile.photoURL ? (
                    <img
                      src={profile.photoURL}
                      alt={profile.id}
                      referrerPolicy="no-referrer"
                      className="w-14 h-14 rounded-full border-2 border-[#e1bc70]/70 object-cover shrink-0 shadow-lg"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-full border-2 border-[#e1bc70]/50 bg-[#081a15] flex items-center justify-center shrink-0">
                      <UserCheck className="w-7 h-7 text-[#83e3b4]" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <h2 className="text-xl sm:text-2xl font-bold text-white truncate">{profile.id}</h2>
                    <p className="text-xs text-[#9eb2a7] truncate mt-0.5">
                      {profile.dorm || '部屋未設定'}
                      {profile.email ? ` · ${profile.email}` : ''}
                    </p>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-[11px] text-[#e1bc70] font-bold">レート</div>
                  <div className="font-mono-num text-3xl font-bold text-[#f4d78e] leading-none mt-1">
                    {profile.rating}
                  </div>
                </div>
              </div>

              <div className="relative grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-white/10 text-xs">
                <div className="p-3.5 rounded-xl bg-[#071813]/90 border border-white/8">
                  <div className="text-[#8ea398]">レート対局</div>
                  <div className="font-mono-num text-xl font-bold text-white mt-1">{profile.games}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#071813]/90 border border-white/8">
                  <div className="text-[#8ea398]">レート1位</div>
                  <div className="font-mono-num text-xl font-bold text-[#83e3b4] mt-1">{profile.wins}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#071813]/90 border border-white/8">
                  <div className="text-[#8ea398]">COMレート</div>
                  <div className="font-mono-num text-xl font-bold text-[#f4d78e] mt-1">{profile.comRating}</div>
                </div>
                <div className="p-3.5 rounded-xl bg-[#071813]/90 border border-white/8">
                  <div className="text-[#8ea398]">COM 1位</div>
                  <div className="font-mono-num text-xl font-bold text-white mt-1">
                    {profile.comWins} / {profile.comGames}
                  </div>
                </div>
              </div>
            </section>

            {/* Profile Edit Form */}
            <form
              onSubmit={handleUpdateProfile}
              className="game-panel-surface p-6 rounded-2xl border border-white/12 space-y-4"
            >
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#e1bc70]" />
                表示設定
              </h3>
              <div className="space-y-4">
                <div>
                  <label htmlFor="profile-display-name" className="block text-xs font-bold text-[#b5c7bd] mb-1.5">
                    表示名
                  </label>
                  <input
                    id="profile-display-name"
                    type="text"
                    required
                    minLength={1}
                    maxLength={24}
                    value={displayName}
                    onChange={e => setDisplayName(e.target.value)}
                    placeholder="プレイヤー名"
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl border border-white/15 bg-[#071712] text-base sm:text-sm text-white placeholder-[#6d8277] focus:outline-none focus:border-[#e1bc70]"
                  />
                </div>
                <div>
                  <label htmlFor="profile-dorm" className="block text-xs font-bold text-[#b5c7bd] mb-1.5">
                    今いる部屋（任意）
                  </label>
                  <input
                    id="profile-dorm"
                    type="text"
                    maxLength={24}
                    value={dorm}
                    onChange={e => setDorm(e.target.value)}
                    placeholder="例: 302号室 / リビング"
                    className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl border border-white/15 bg-[#071712] text-base sm:text-sm text-white placeholder-[#6d8277] focus:outline-none focus:border-[#e1bc70]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="btn-gold-cta min-h-[46px] px-7 py-2.5 rounded-xl disabled:opacity-50 text-[#0c2019] font-extrabold text-sm tracking-wide cursor-pointer"
                >
                  {busy ? '保存中...' : '変更を保存'}
                </button>
              </div>
              {notice && <p className="text-xs font-medium text-[#83e3b4]">{notice}</p>}
              {error && <p className="text-xs font-medium text-[#ff9e82]">{error}</p>}
            </form>

            {/* Ranked Match Notification Settings (Push & Email) */}
            <section className="game-panel-surface p-6 rounded-2xl border border-[#e1bc70]/30 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#e1bc70]" />
                  レート戦・通知設定
                </h3>
                <PWAInstallButton />
              </div>

              {/* 1. Web Push for 5-Player Match Ready */}
              <div className="p-4 rounded-xl bg-[#071813]/90 border border-white/10 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#fbf6ea] flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-[#83e3b4] shrink-0" />
                      <span>5人集合プッシュ通知（スマホ別アプリ対応）</span>
                    </div>
                    <p className="text-xs text-[#9eb2a7] leading-relaxed">
                      レート戦参加中に別アプリへ切り替えても最大30分間待機を維持し、5人揃った瞬間に端末へ通知します。
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {notificationSettings?.pushSubscribed ? (
                      <button
                        type="button"
                        disabled={notificationBusy}
                        onClick={onDisablePush}
                        className="min-h-[42px] px-4 py-2 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 text-xs font-bold text-[#d2e0d9] flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <BellOff className="w-3.5 h-3.5" />
                        通知をOFF
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={notificationBusy}
                        onClick={onEnablePush}
                        className="btn-gold-cta min-h-[42px] px-4 py-2 rounded-lg text-[#0c2019] text-xs font-extrabold flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap cursor-pointer"
                      >
                        <Bell className="w-3.5 h-3.5" />
                        {notificationBusy ? '設定中...' : 'プッシュ通知をON'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/8 text-[11px] text-[#9eb2a7]">
                  <span>
                    状態:{' '}
                    {notificationSettings?.pushSubscribed ? (
                      <strong className="text-[#83e3b4]">
                        ON（登録端末 {notificationSettings.pushDeviceCount}台）
                      </strong>
                    ) : !isPushSupported() ? (
                      <strong className="text-[#f4d78e]">iPhoneはホーム画面に追加後に利用可能</strong>
                    ) : getNotificationPermission() === 'denied' ? (
                      <strong className="text-[#ff9e82]">ブラウザ設定で通知がブロック中</strong>
                    ) : (
                      <strong className="text-[#c5d6cd]">OFF</strong>
                    )}
                  </span>
                  {notificationSettings?.pushSubscribed && (
                    <button
                      type="button"
                      disabled={notificationBusy}
                      onClick={onTestPush}
                      className="min-h-[34px] px-3 py-1 rounded-md border border-[#e1bc70]/35 bg-[#0c241d] hover:bg-[#13352a] text-[#f4d78e] font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      テスト通知を送る
                    </button>
                  )}
                </div>
              </div>

              {/* 2. Email Alerts when Another Player Joins Ranked Queue */}
              <div className="p-4 rounded-xl bg-[#071813]/90 border border-white/10 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#fbf6ea] flex items-center gap-2">
                      <Mail className="w-4 h-4 text-[#e1bc70] shrink-0" />
                      <span>レート戦募集メール通知</span>
                    </div>
                    <p className="text-xs text-[#9eb2a7] leading-relaxed">
                      誰かがレート戦に参加したとき、登録メールアドレス（{profile.email || '未登録'}）へ募集メールを送信します。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={notificationSettings?.emailNotifyOnRankedJoin ?? true}
                    disabled={notificationBusy || !profile.email}
                    onClick={() => onToggleEmailNotify(!(notificationSettings?.emailNotifyOnRankedJoin ?? true))}
                    className={`min-h-[42px] px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                      (notificationSettings?.emailNotifyOnRankedJoin ?? true)
                        ? 'border border-[#83e3b4]/50 bg-[#0e3026] text-[#83e3b4] hover:bg-[#144033]'
                        : 'border border-white/20 bg-white/5 text-[#b5c7bd] hover:bg-white/10'
                    }`}
                  >
                    {(notificationSettings?.emailNotifyOnRankedJoin ?? true) ? '受信 ON' : '受信 OFF'}
                  </button>
                </div>

                {notificationSettings && !notificationSettings.emailDeliveryConfigured && (
                  <p className="text-[11px] text-[#f4d78e]/90 pt-2 border-t border-white/8">
                    ※ 実際のメール送信を有効にするには、管理者が Settings &gt; Secrets に RESEND_API_KEY または SMTP 設定を登録してください。
                  </p>
                )}
              </div>
            </section>
          </div>
        ) : (
          <section className="game-panel-surface p-6 sm:p-8 rounded-2xl border border-[#e1bc70]/35 space-y-5">
            {error && (
              <div className="p-3 rounded-xl border border-[#ff9e82]/40 bg-[#2e1a18] text-xs text-[#ffb8a3]">
                {error}
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              data-testid="google-signin-btn"
              onClick={handleGoogleLogin}
              className="min-h-[52px] w-full px-5 py-3 rounded-xl bg-white hover:bg-[#f3f4f6] disabled:opacity-50 text-[#1f2937] font-bold text-sm flex items-center justify-center gap-3 shadow-lg transition-colors cursor-pointer"
            >
              <GoogleIcon />
              <span>{busy ? 'Google認証中...' : 'Googleアカウントで登録 / ログイン'}</span>
            </button>
          </section>
        )}
      </main>
    </div>
  );
}
