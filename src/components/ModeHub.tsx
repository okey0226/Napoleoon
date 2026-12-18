import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  BellRing,
  BookOpen,
  Check,
  ChevronRight,
  Coins,
  Copy,
  Cpu,
  History,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Sparkles,
  Trophy,
  User,
  Users,
  Volume2,
  VolumeX,
  WifiOff,
  X,
} from 'lucide-react';
import type { LeaderboardEntry, ScreenId, UserProfile } from '../types/app.ts';
import type { RematchPublicView } from '../game/rematch.ts';
import type { NotificationSettingsState } from '../utils/pushNotifications.ts';
import type { StampWallet } from '../utils/stampWallet.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { FriendChatPanel } from './FriendChatPanel.tsx';
import type { FriendChatMessage } from '../utils/friendChat.ts';
import { subscribeLeaderboard } from '../firebase.ts';
import { buildRoomInviteUrl, normalizeRoomCode } from '../utils/profileHelpers.ts';
import { formatQueueDuration } from '../utils/rankedHelpers.ts';
import { TURN_FREE_SECONDS, TURN_BANK_SECONDS } from '../game/timers.ts';
import { formatRemainingSaveTime, type ComMatchSaveSummary } from '../utils/comMatchSave.ts';
import titleSalonBackdrop from '../assets/images/title_salon_backdrop_1795258754146.jpg';
import bannerRankedDuel from '../assets/images/banner_ranked_duel_1795258754017.jpg';
import bannerComTactics from '../assets/images/banner_com_tactics_1795258752406.jpg';
import bannerFriendLounge from '../assets/images/banner_friend_lounge_1795258753298.jpg';

export interface FriendLobbyMemberInfo {
  name: string;
  connected: boolean;
  host: boolean;
}

export interface FriendLobbyViewState {
  code: string;
  count: number;
  connectedCount?: number;
  host: boolean;
  members?: FriendLobbyMemberInfo[];
}

interface ModeHubProps {
  mode: 'hub' | 'extra';
  profile: UserProfile | null;
  wallet?: StampWallet | null;
  comRating?: number;
  isOnline: boolean;
  wsConnected: boolean;
  presenceCount: number;
  rankedQueueSize: number;
  queueStatusText: string | null;
  queueJoinedAt: number | null;
  friendLobby: FriendLobbyViewState | null;
  resumableMatch: { matchId: string; mode: 'ranked' | 'friend'; round: number; reconnectToken?: string | null } | null;
  savedComMatch?: ComMatchSaveSummary | null;
  rematchState: RematchPublicView | null;
  muted: boolean;
  notificationSettings: NotificationSettingsState | null;
  notificationBusy: boolean;
  onEnablePush: () => void;
  onToggleMute: () => void;
  onOpenRules: () => void;
  onNavigate: (screen: ScreenId) => void;
  onOpenGacha?: () => void;
  onStartCom: () => void;
  onResumeCom?: () => void;
  onJoinRanked: () => void;
  onCreateFriend: (code: string) => void;
  onJoinFriend: (code: string) => void;
  onStartFriendNow: () => void;
  onResumeActiveMatch: () => void;
  onToggleRematchReady: (ready: boolean) => void;
  onRematchStartNow: () => void;
  onLeaveRematchGroup: () => void;
  onCancelQueueOrRoom: () => void;
  friendChatMessages?: readonly FriendChatMessage[];
  friendChatSelfId?: string | null;
  onSendFriendChat?: (text: string) => boolean;
}

export function ModeHub({
  mode,
  profile,
  wallet = null,
  comRating = profile?.comRating ?? 1000,
  isOnline,
  wsConnected,
  presenceCount,
  rankedQueueSize,
  queueStatusText,
  queueJoinedAt,
  friendLobby,
  resumableMatch,
  savedComMatch = null,
  rematchState,
  muted,
  notificationSettings,
  notificationBusy,
  onEnablePush,
  onToggleMute,
  onOpenRules,
  onNavigate,
  onOpenGacha,
  onStartCom,
  onResumeCom,
  onJoinRanked,
  onCreateFriend,
  onJoinFriend,
  onStartFriendNow,
  onResumeActiveMatch,
  onToggleRematchReady,
  onRematchStartNow,
  onLeaveRematchGroup,
  onCancelQueueOrRoom,
  friendChatMessages = [],
  friendChatSelfId = null,
  onSendFriendChat,
}: ModeHubProps) {
  const [friendCode, setFriendCode] = useState('');
  const isComposingFriendRef = useRef(false);
  const [rankingOpen, setRankingOpen] = useState(false);
  const [rankingLoading, setRankingLoading] = useState(false);
  const [leaders, setLeaders] = useState<LeaderboardEntry[]>([]);
  const [showAllLeaders, setShowAllLeaders] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedPassphrase, setCopiedPassphrase] = useState(false);
  const [queueElapsedSec, setQueueElapsedSec] = useState(0);
  const [imgErrors, setImgErrors] = useState<Record<string, boolean>>({});
  const normalizedFriendPreview = normalizeRoomCode(friendCode);

  const markImgErr = (key: string) => {
    setImgErrors(prev => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  useEffect(() => {
    if (!queueJoinedAt) {
      setQueueElapsedSec(0);
      return;
    }
    const update = () => setQueueElapsedSec(Math.max(0, Math.floor((Date.now() - queueJoinedAt) / 1000)));
    update();
    const iv = setInterval(update, 1000);
    return () => clearInterval(iv);
  }, [queueJoinedAt]);

  useEffect(() => {
    if (mode !== 'hub' || !rankingOpen) return;
    setRankingLoading(true);
    const unsub = subscribeLeaderboard(
      rows => {
        setLeaders(rows);
        setRankingLoading(false);
      },
      () => {
        setRankingLoading(false);
      },
    );
    return () => unsub();
  }, [mode, rankingOpen]);

  useEffect(() => {
    if (!rankingOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRankingOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rankingOpen]);

  const handleCopyInvite = async () => {
    if (!friendLobby?.code) return;
    const url = buildRoomInviteUrl(window.location.origin, friendLobby.code);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2200);
    } catch {}
  };

  // Fallback extra screen if explicitly routed
  if (mode === 'extra') {
    return (
      <div className="relative min-h-[100dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] bg-[#061310] overflow-hidden">
        <div className="relative z-10 px-4 sm:px-8 pt-[calc(1.5rem+var(--safe-top))] pb-6 max-w-4xl mx-auto">
          <div className="flex items-center justify-between mb-6">
            <button
              type="button"
              onClick={() => onNavigate('hub')}
              className="min-h-[44px] flex items-center gap-1.5 text-sm text-[#cbd8d1] hover:text-white transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
              ロビーへ戻る
            </button>
          </div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#fbf6ea] mb-5">戦績・その他</h1>
          <div className="game-panel-surface flex items-center justify-between gap-4 p-5 rounded-xl border border-[#e1bc70]/30">
            <div className="flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-lg border border-[#e1bc70]/30 bg-[#081a15] flex items-center justify-center shrink-0">
                <History className="w-5 h-5 text-[#e1bc70]" />
              </div>
              <div>
                <h2 className="text-base font-bold text-white">戦績・対局履歴</h2>
                <p className="text-xs text-[#9cb5a9] mt-0.5">順位分布・役職別勝率・各局ログを確認</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('past-games')}
              className="btn-gold-cta min-h-[44px] px-6 py-2 rounded-lg text-[#0b1c16] font-bold text-xs whitespace-nowrap"
            >
              開く
            </button>
          </div>
        </div>
      </div>
    );
  }

  const displayedLeaders = showAllLeaders ? leaders : leaders.slice(0, 6);

  return (
    <div className="relative min-h-[100dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] flex flex-col bg-[#061310] overflow-x-hidden">
      {/* Ambient Salon Key-Art Backdrop */}
      <div className="fixed inset-0 pointer-events-none" aria-hidden="true">
        {!imgErrors.bg && (
          <img
            src={titleSalonBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => markImgErr('bg')}
            className="w-full h-full object-cover object-center opacity-25 scale-105 blur-[2px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#05120f]/92 via-[#071915]/88 to-[#040d0b]/96" />
      </div>

      {/* Top Game HUD Bar (3 Zones: Player Nameplate — Clean Nav Links — Presence & Audio) */}
      <header className="relative z-20 pt-[var(--safe-top)] border-b border-[#e1bc70]/20 bg-[#061511]/88 backdrop-blur-md">
        <div className="max-w-[1380px] mx-auto px-3 sm:px-6 lg:px-8 h-14 sm:h-[72px] flex items-center justify-between gap-2 sm:gap-4">
          {/* Zone 1: Player Nameplate (Social Game Top-Left Profile Banner) */}
          <button
            type="button"
            onClick={() => onNavigate('profile')}
            className="min-h-[46px] flex items-center gap-3 pr-3 py-1 rounded-xl hover:bg-white/5 transition-colors text-left min-w-0 shrink cursor-pointer"
          >
            <div className="relative w-10 h-10 sm:w-11 sm:h-11 rounded-xl border border-[#e1bc70]/55 bg-[#0c261f] flex items-center justify-center overflow-hidden shrink-0 shadow-md">
              {profile?.photoURL ? (
                <img
                  src={profile.photoURL}
                  alt={profile.id}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <User className="w-5 h-5 text-[#e1bc70]" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm sm:text-[15px] font-bold text-[#fbf6ea] truncate max-w-[130px] sm:max-w-[190px]">
                  {profile ? profile.id : 'ゲストプレイヤー'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-[#9eb7ab] whitespace-nowrap">
                {profile ? (
                  <>
                    <span className="font-mono-num font-bold text-[#f4d78e]">R{profile.rating}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      data-testid="hub-wallet-points"
                      className="font-mono-num font-bold text-[#83e3b4] inline-flex items-center gap-0.5"
                    >
                      <Coins className="w-3 h-3" />
                      {wallet?.points ?? 0}pt
                    </span>
                    {profile.dorm && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[100px] hidden sm:inline">{profile.dorm}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span className="text-[#e1bc70] font-semibold">Googleでログイン</span>
                )}
              </div>
            </div>
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links */}
          <nav className="hidden md:flex items-center gap-7 text-xs font-semibold text-[#c5d6cd]">
            <button
              type="button"
              onClick={() => onNavigate('past-games')}
              className="min-h-[44px] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              戦績・履歴
            </button>
            <button
              type="button"
              onClick={() => onNavigate('strategy')}
              className="min-h-[44px] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              AI戦略ラボ
            </button>
            <button
              type="button"
              onClick={onOpenRules}
              className="min-h-[44px] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              ルール
            </button>
            <button
              type="button"
              onClick={() => onNavigate('profile')}
              className="min-h-[44px] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              プロフィール
            </button>
            <button
              type="button"
              onClick={() => onNavigate('title')}
              className="min-h-[44px] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              タイトル
            </button>
          </nav>

          {/* Zone 3: Presence Info + PWA Install + Audio Toggle */}
          <div className="flex items-center gap-2 sm:gap-3.5 shrink-0">
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#9cb5a9] font-mono-num whitespace-nowrap">
              <span>オンライン <strong className="text-[#f3f5ef]">{presenceCount}</strong></span>
              <span aria-hidden="true">·</span>
              <span>待機 <strong className="text-[#f4d78e]">{rankedQueueSize}/5</strong></span>
            </div>
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onOpenRules}
              aria-label="ルールを見る"
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center text-[#c5d6cd] hover:text-[#f4d78e] transition-colors"
            >
              <BookOpen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? '音声オン' : '音声オフ'}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] hover:border-[#e1bc70]/40 text-[#c5d6cd] hover:text-[#f4d78e] transition-colors cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#e1bc70]" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Lobby Content */}
      <main className="relative z-10 flex-1 w-full max-w-[1380px] mx-auto px-3 sm:px-6 lg:px-8 py-2 sm:py-6 flex flex-col gap-2 sm:gap-5">
        {/* Critical Status Banners (Offline / Resumable Match / Active Queue or Room) */}
        {!isOnline && (
          <div
            role="alert"
            className="p-4 rounded-xl border border-[#ff8b7b]/60 bg-[#361714]/95 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <WifiOff className="w-5 h-5 text-[#ff9e82] shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-bold text-white">オフラインです</div>
                <p className="text-xs text-[#ffd2c8] mt-0.5">
                  ネットワーク接続が切れています。通信回復後にページを再読み込み（リフレッシュ）してください。
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn-gold-cta min-h-[44px] px-4 py-2 rounded-lg text-[#0c2019] font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              ページを再読み込み
            </button>
          </div>
        )}

        {resumableMatch && (
          <div className="p-4 rounded-xl border border-[#83e3b4]/55 bg-[#0e3026]/95 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg">
            <div>
              <div className="text-sm font-bold text-[#9cf0c5]">
                進行中の{resumableMatch.mode === 'ranked' ? 'レート戦' : '友人戦'}（第{resumableMatch.round}局）があります
              </div>
              <p className="text-xs text-[#b7d1c4] mt-0.5">
                現在の席へそのまま復帰して対局を続けられます。
              </p>
            </div>
            <button
              type="button"
              onClick={onResumeActiveMatch}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-[#83e3b4] hover:bg-[#9eecc4] text-[#072017] font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              対局に復帰する
            </button>
          </div>
        )}

        {savedComMatch && (
          <div
            data-testid="saved-com-match-banner"
            className="game-panel-surface p-4 rounded-xl border-[1.5px] border-[#e1bc70]/55 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm font-bold text-[#f4d78e]">
                <span>保存中のCOM戦（第{savedComMatch.round}局）があります</span>
                <span className="font-mono-num text-xs text-[#83e3b4]">
                  {formatRemainingSaveTime(savedComMatch.remainingMs)}
                </span>
              </div>
              <p className="text-xs text-[#c7d7ce] mt-0.5">
                保存中の対局を再開するまで新しいCOM戦は開始できません（48時間経過でペナルティなし自動破棄）。
              </p>
            </div>
            {onResumeCom && (
              <button
                type="button"
                data-testid="resume-com-btn"
                onClick={onResumeCom}
                className="btn-gold-cta min-h-[44px] px-5 py-2 rounded-lg text-[#0b1c16] font-extrabold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RotateCcw className="relative z-10 w-3.5 h-3.5" />
                <span className="relative z-10">続きから再開</span>
              </button>
            )}
          </div>
        )}

        {rematchState && !queueStatusText && !friendLobby && (
          <div
            data-testid="rematch-retention-banner"
            className="game-panel-surface p-4 rounded-lg border-[1.5px] border-[#83e3b4]/55 flex flex-col gap-3 shadow-lg"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[#9cf0c5]">
                  <RotateCcw className="w-4 h-4 shrink-0" />
                  <span>
                    前回のメンバーとマッチング維持中（
                    {rematchState.mode === 'ranked'
                      ? 'レート戦'
                      : `友達対戦${rematchState.code ? ` · ${rematchState.code}` : ''}`}
                    ）
                  </span>
                  <span className="font-mono-num text-xs text-[#f4d78e]">
                    再戦準備 {rematchState.readyCount}/{rematchState.activeCount}人
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {rematchState.members.map(m => {
                    const statusLabel =
                      m.status === 'ready'
                        ? '再戦準備OK'
                        : m.status === 'left'
                          ? '退出'
                          : m.inLobby
                            ? 'ロビー待機'
                            : '結果画面';
                    const chipCls =
                      m.status === 'ready'
                        ? 'border-[#83e3b4]/55 bg-[#0f3529] text-[#a3f4cb]'
                        : m.status === 'left'
                          ? 'border-white/10 bg-white/5 text-[#6d8277] line-through'
                          : 'border-[#e1bc70]/35 bg-[#112620] text-[#dce6e0]';
                    return (
                      <span
                        key={m.seat}
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-semibold ${chipCls}`}
                      >
                        <span className="truncate max-w-[100px]">{m.username}</span>
                        <span className="text-[10px] opacity-85">{statusLabel}</span>
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="lobby-rematch-ready-btn"
                  onClick={() => onToggleRematchReady(rematchState.myStatus !== 'ready')}
                  className={`min-h-[42px] px-4 py-2 rounded-md text-xs font-extrabold whitespace-nowrap cursor-pointer transition-colors ${
                    rematchState.myStatus === 'ready'
                      ? 'border border-[#83e3b4]/60 bg-[#123d2f] text-[#a8f5ce] hover:bg-[#184c3b]'
                      : 'btn-gold-cta text-[#0b1c16]'
                  }`}
                >
                  <span className="relative z-10">
                    {rematchState.myStatus === 'ready' ? '再戦待機中（解除）' : '同じメンバーで再戦する'}
                  </span>
                </button>
                {rematchState.canStartNow && (
                  <button
                    type="button"
                    onClick={onRematchStartNow}
                    className="btn-bankara-brass-dark min-h-[42px] px-3.5 py-2 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer"
                  >
                    <span className="relative z-10">COM補充して再戦</span>
                  </button>
                )}
                {rematchState.canRequeueGroup && (
                  <button
                    type="button"
                    onClick={onRematchStartNow}
                    className="btn-bankara-brass-dark min-h-[42px] px-3.5 py-2 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer"
                  >
                    <span className="relative z-10">このメンバーでレート戦募集</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onLeaveRematchGroup}
                  className="btn-bankara-iron min-h-[42px] px-3.5 py-2 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  <span className="relative z-10">維持を解除</span>
                </button>
              </div>
            </div>
            {rematchState.mode === 'friend' && onSendFriendChat && (
              <FriendChatPanel
                variant="lobby"
                messages={friendChatMessages}
                selfId={friendChatSelfId}
                wsConnected={wsConnected && isOnline}
                onSend={onSendFriendChat}
                title={`友人戦チャット${rematchState.code ? `（${rematchState.code}）` : ''}`}
              />
            )}
          </div>
        )}

        {(queueStatusText || friendLobby) && (
          <div className="game-panel-surface p-4 rounded-lg border-[1.5px] border-[#b89450]/55 flex flex-col gap-3 shadow-lg">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm font-bold text-[#f4d78e]">
                  <span>
                    {friendLobby
                      ? `ルーム「${friendLobby.code}」 · ${friendLobby.count}/5人`
                      : queueStatusText}
                  </span>
                  {friendLobby && typeof friendLobby.connectedCount === 'number' && friendLobby.connectedCount < friendLobby.count && (
                    <span className="text-xs font-semibold text-[#ffbf9f]">
                      （接続中 {friendLobby.connectedCount}人）
                    </span>
                  )}
                  {!friendLobby && queueJoinedAt && (
                    <span className="font-mono-num text-xs font-semibold text-[#cbe0d5]">
                      経過 {formatQueueDuration(queueElapsedSec)}
                    </span>
                  )}
                </div>
                {friendLobby && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-[#9cb4a8]">
                      10局戦 · 制限時間なし
                    </div>
                    {friendLobby.members && friendLobby.members.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5" data-testid="friend-lobby-members">
                        {friendLobby.members.map((m, idx) => (
                          <span
                            key={`${m.name}-${idx}`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              m.connected
                                ? 'border-[#83e3b4]/45 bg-[#0f3529] text-[#a3f4cb]'
                                : 'border-[#ff9e82]/45 bg-[#2d1815] text-[#ffb8a3]'
                            }`}
                          >
                            <span className="truncate max-w-[110px]">{m.name}</span>
                            {m.host && <span className="text-[10px] text-[#f4d78e]">[ホスト]</span>}
                            {!m.connected && <span className="text-[10px]">(復帰待ち)</span>}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {!friendLobby && (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#9cb4a8]">
                      <span className="flex items-center gap-1" aria-label={`待機席 ${rankedQueueSize} / 5`}>
                        {[0, 1, 2, 3, 4].map(slot => (
                          <span
                            key={slot}
                            className={`w-5 h-1.5 border transition-colors ${
                              slot < rankedQueueSize
                                ? 'bg-[#e1bc70] border-[#f8e5ae]/70'
                                : 'bg-[#09120f] border-white/20'
                            }`}
                          />
                        ))}
                      </span>
                      <span>5人揃い次第自動で開始 · 10局戦 · {TURN_FREE_SECONDS}+{TURN_BANK_SECONDS}秒</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px] text-[#83e3b4]">
                      <Smartphone className="w-3.5 h-3.5 shrink-0" />
                      <span>別アプリへ切り替えても待機を継続します（最大30分）</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!friendLobby && (
                  notificationSettings?.pushSubscribed ? (
                    <button
                      type="button"
                      onClick={() => onNavigate('profile')}
                      className="min-h-[40px] px-3 py-2 rounded-md border border-[#83e3b4]/45 bg-[#0e2d23]/90 text-[#83e3b4] text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer hover:bg-[#143a2e] transition-colors"
                    >
                      <BellRing className="w-3.5 h-3.5 shrink-0" />
                      <span>5人集合通知 ON</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={notificationBusy}
                      onClick={onEnablePush}
                      className="btn-bankara-brass-dark min-h-[40px] px-3.5 py-2 rounded-md text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <Bell className="relative z-10 w-3.5 h-3.5 text-[#f4d78e]" />
                      <span className="relative z-10">{notificationBusy ? '設定中...' : '5人集合プッシュ通知をON'}</span>
                    </button>
                  )
                )}
                {friendLobby && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(friendLobby.code);
                          setCopiedPassphrase(true);
                          setTimeout(() => setCopiedPassphrase(false), 2000);
                        } catch {}
                      }}
                      className="btn-bankara-iron min-h-[40px] px-3 py-2 rounded-md text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedPassphrase ? <Check className="relative z-10 w-3.5 h-3.5 text-[#83e3b4]" /> : <Copy className="relative z-10 w-3.5 h-3.5" />}
                      <span className="relative z-10">{copiedPassphrase ? '合言葉をコピー済み' : '合言葉をコピー'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="btn-bankara-brass-dark min-h-[40px] px-3.5 py-2 rounded-md text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      {copiedCode ? <Check className="relative z-10 w-3.5 h-3.5 text-[#83e3b4]" /> : <Copy className="relative z-10 w-3.5 h-3.5" />}
                      <span className="relative z-10">{copiedCode ? '招待リンクをコピー済み' : '招待リンクをコピー'}</span>
                    </button>
                  </>
                )}
                {friendLobby?.host && (
                  <button
                    type="button"
                    onClick={onStartFriendNow}
                    className="btn-gold-cta min-h-[40px] px-4 py-2 rounded-md font-extrabold text-xs whitespace-nowrap cursor-pointer"
                  >
                    <span className="relative z-10">COM補充して開始</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCancelQueueOrRoom}
                  className="btn-bankara-iron min-h-[40px] px-4 py-2 rounded-md text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  <span className="relative z-10">キャンセル</span>
                </button>
              </div>
            </div>
            {friendLobby && onSendFriendChat && (
              <FriendChatPanel
                variant="lobby"
                messages={friendChatMessages}
                selfId={friendChatSelfId}
                wsConnected={wsConnected && isOnline}
                onSend={onSendFriendChat}
                title={`友人戦チャット（ルーム ${friendLobby.code}）`}
              />
            )}
          </div>
        )}

        {/* Asymmetric Game Lobby Stage: 8-Col Dominant Battle Canvas + 4-Col Compact Launcher Rail */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-2 sm:gap-5 items-stretch">
          {/* LEFT 8-COL: Giant Hero Mode + Asymmetric 7:5 Secondary Strip */}
          <div className="lg:col-span-8 flex flex-col gap-2 sm:gap-4">
            {/* DOMINANT HERO STAGE: Ranked Battle (Forged Black-Iron & Tarnished Brass Plate) */}
            <article className="mode-banner-card bankara-hero-plate group relative flex-1 rounded-lg overflow-hidden min-h-[132px] sm:min-h-[370px] lg:min-h-[430px] flex flex-col justify-between p-3.5 sm:p-9">
              {/* Background Key Art + Heavy Ink Vignette + Weathered Distress Film */}
              <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
                {!imgErrors.ranked && (
                  <img
                    src={bannerRankedDuel}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => markImgErr('ranked')}
                    className="w-full h-full object-cover object-right scale-[1.01] contrast-[1.08] saturate-[0.86] transition-transform duration-500 group-hover:scale-[1.035]"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-r from-[#050c0a]/96 via-[#081511]/80 to-[#081511]/20" />
                <div className="absolute inset-0 bg-gradient-to-t from-[#040a08]/94 via-transparent to-[#040a08]/42" />
                <div className="bankara-distress-film absolute inset-0 opacity-75" />
              </div>

              {/* Forged Brass Corner Rivets + Outer Frame Guard */}
              <span className="bankara-rivet pointer-events-none absolute top-3 left-3 z-20" aria-hidden="true" />
              <span className="bankara-rivet pointer-events-none absolute top-3 right-3 z-20" aria-hidden="true" />
              <span className="bankara-rivet pointer-events-none absolute bottom-3 left-3 z-20" aria-hidden="true" />
              <span className="bankara-rivet pointer-events-none absolute bottom-3 right-3 z-20" aria-hidden="true" />
              <div className="pointer-events-none absolute top-2 left-2 w-7 h-7 border-t-2 border-l-2 border-[#d4aa58]/70" aria-hidden="true" />
              <div className="pointer-events-none absolute bottom-2 right-2 w-7 h-7 border-b-2 border-r-2 border-[#d4aa58]/55" aria-hidden="true" />

              {/* Top Row: Queue Status */}
              <div className="relative z-10 flex items-center justify-between gap-3 pt-0.5 sm:pt-1">
                <div className="inline-flex items-center gap-2 text-xs font-mono-num text-[#d8e0da]">
                  <Trophy className="w-4 h-4 text-[#e0b862]" />
                  <span>
                    待機 <strong className="text-[#f4d78e]">{rankedQueueSize}/5人</strong>
                  </span>
                  {!wsConnected && isOnline && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#ff9e82] font-sans">接続中...</span>
                    </>
                  )}
                </div>

                {/* Live 5-Seat Forged Brass Queue Bars */}
                <div className="flex items-center gap-1.5" aria-hidden="true">
                  {[0, 1, 2, 3, 4].map(slot => (
                    <span
                      key={slot}
                      className={`h-2 w-5 sm:w-8 border transition-colors ${
                        slot < rankedQueueSize
                          ? 'bg-gradient-to-b from-[#f4d98d] to-[#b5842e] border-[#f8e5ae]/80 shadow-[0_0_8px_rgba(244,215,142,0.55)]'
                          : 'bg-[#09120f]/90 border-white/20 shadow-[inset_0_1px_2px_rgba(0,0,0,0.9)]'
                      }`}
                    />
                  ))}
                </div>
              </div>

              {/* Bottom Focal Anchor: Heavy Engraved Title + Forged Brass CTA */}
              <div className="relative z-10 mt-auto pt-2 sm:pt-10 flex flex-col sm:flex-row sm:items-end justify-between gap-2 sm:gap-5">
                <div>
                  <h1 className="text-2xl sm:text-5xl lg:text-[3.5rem] font-black text-[#f8f1e0] tracking-tight leading-none drop-shadow-[0_4px_0_rgba(0,0,0,0.88)]">
                    レートバトル
                  </h1>
                  <div className="bankara-brush-rule mt-1.5 sm:mt-3.5 w-20 sm:w-36" />
                </div>

                <button
                  type="button"
                  data-testid="join-ranked-btn"
                  disabled={!isOnline}
                  onClick={onJoinRanked}
                  className="btn-gold-cta min-h-[44px] sm:min-h-[54px] px-5 sm:px-8 py-2 sm:py-3.5 rounded-md disabled:opacity-45 font-black tracking-[0.04em] text-sm sm:text-base flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span className="relative z-10">
                    {profile ? (queueStatusText ? '対戦相手を検索中...' : 'レート戦を探す') : 'Googleログインして参加'}
                  </span>
                  <ChevronRight className="relative z-10 w-5 h-5 stroke-[2.5]" />
                </button>
              </div>
            </article>

            {/* ASYMMETRIC SECONDARY STRIP: 7-Col Forged Bronze Friend Bar + 5-Col Oxidized-Steel COM Tile */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-4 shrink-0">
              {/* Friend Room Horizontal Plate (7 cols — Burnished Bronze & Black Iron) */}
              <article className="sm:col-span-7 mode-banner-card bankara-bronze-plate relative rounded-lg overflow-hidden flex flex-col justify-between p-2.5 sm:p-5 min-h-[90px] sm:min-h-[150px]">
                <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
                  {!imgErrors.friend && (
                    <img
                      src={bannerFriendLounge}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={() => markImgErr('friend')}
                      className="w-full h-full object-cover object-center opacity-50 contrast-[1.1] saturate-[0.8]"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-r from-[#060d0b]/96 via-[#0a1612]/86 to-[#0a1612]/58" />
                  <div className="bankara-distress-film absolute inset-0 opacity-75" />
                </div>

                {/* Corner Rivets */}
                <span className="bankara-rivet pointer-events-none absolute top-2.5 right-2.5 z-20 opacity-85" aria-hidden="true" />
                <span className="bankara-rivet pointer-events-none absolute bottom-2.5 left-2.5 z-20 opacity-70" aria-hidden="true" />

                <div className="relative z-10 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#dfa95b] shrink-0" />
                    <h2 className="text-base sm:text-xl font-black text-[#f6efe0] tracking-tight drop-shadow-[0_2px_0_rgba(0,0,0,0.85)]">
                      友達対戦
                    </h2>
                  </div>
                  <span className="text-[11px] font-bold text-[#e2c286]">制限時間なし</span>
                </div>

                <div className="relative z-10 mt-1.5 sm:mt-4 flex flex-row items-center gap-1.5 sm:gap-2">
                  <div className="relative flex-1 min-w-0 flex items-center">
                    <input
                      type="text"
                      value={friendCode}
                      onCompositionStart={() => {
                        isComposingFriendRef.current = true;
                      }}
                      onCompositionEnd={e => {
                        isComposingFriendRef.current = false;
                        setFriendCode(e.currentTarget.value);
                      }}
                      onChange={e => {
                        const raw = e.target.value;
                        if (isComposingFriendRef.current) {
                          setFriendCode(raw);
                        } else {
                          setFriendCode(raw.slice(0, 32));
                        }
                      }}
                      autoCapitalize="none"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck={false}
                      enterKeyHint="go"
                      placeholder="合言葉（日本語・英数字OK）"
                      aria-label="合言葉"
                      className="bankara-input w-full min-h-[44px] pl-3 pr-8 py-1.5 rounded-md text-base sm:text-xs tracking-wide text-[#f5efe2] placeholder-[#7f9389]"
                    />
                    {friendCode.length > 0 && (
                      <button
                        type="button"
                        aria-label="合言葉をクリア"
                        onClick={() => setFriendCode('')}
                        className="absolute right-1 p-1.5 rounded text-[#9bb3a7] hover:text-[#f5efe2] cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <div className="flex gap-1.5 sm:gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid="friend-create-btn"
                      onClick={() => onCreateFriend(normalizedFriendPreview)}
                      className="btn-bankara-brass-dark min-h-[44px] px-3 sm:px-4 py-2 rounded-md text-xs font-extrabold tracking-wide whitespace-nowrap cursor-pointer"
                    >
                      <span className="relative z-10">作成</span>
                    </button>
                    <button
                      type="button"
                      data-testid="friend-join-btn"
                      onClick={() => onJoinFriend(normalizedFriendPreview)}
                      className="btn-bankara-iron min-h-[44px] px-3 sm:px-4 py-2 rounded-md text-xs font-bold tracking-wide whitespace-nowrap cursor-pointer"
                    >
                      <span className="relative z-10">参加</span>
                    </button>
                  </div>
                </div>
                {friendCode.length > 0 && normalizedFriendPreview && normalizedFriendPreview !== friendCode && (
                  <p className="relative z-10 mt-1 text-[11px] text-[#c7d7ce]">
                    使用する合言葉: <strong className="text-[#f4d78e]">{normalizedFriendPreview}</strong>
                  </p>
                )}
              </article>

              {/* COM Quick Launch Plate (5 cols — Oxidized Steel & Patinated Verdigris Iron) */}
              <button
                type="button"
                data-testid="start-com-btn"
                disabled={Boolean(savedComMatch)}
                aria-disabled={Boolean(savedComMatch)}
                onClick={onStartCom}
                className={`sm:col-span-5 mode-banner-card bankara-steel-plate group relative rounded-lg overflow-hidden flex flex-col justify-between p-2.5 sm:p-5 min-h-[78px] sm:min-h-[150px] text-left ${
                  savedComMatch ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
                  {!imgErrors.com && (
                    <img
                      src={bannerComTactics}
                      alt=""
                      referrerPolicy="no-referrer"
                      onError={() => markImgErr('com')}
                      className="w-full h-full object-cover object-center opacity-55 contrast-[1.12] saturate-[0.78] transition-transform duration-500 group-hover:scale-105"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-tr from-[#050d0b]/96 via-[#081612]/82 to-[#091814]/38" />
                  <div className="bankara-distress-film absolute inset-0 opacity-75" />
                </div>

                {/* Steel Rivets */}
                <span className="bankara-rivet-steel pointer-events-none absolute top-2.5 right-2.5 z-20" aria-hidden="true" />
                <span className="bankara-rivet-steel pointer-events-none absolute bottom-2.5 left-2.5 z-20 opacity-75" aria-hidden="true" />

                <div className="relative z-10 flex items-center justify-between gap-2 w-full">
                  <div className="flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-[#8adbb4] shrink-0" />
                    <span className="text-base sm:text-xl font-black text-[#f4f8f5] tracking-tight drop-shadow-[0_2px_0_rgba(0,0,0,0.85)]">
                      COM戦
                    </span>
                  </div>
                  <span
                    data-testid="hub-com-rating"
                    className="mr-4 px-2 py-0.5 rounded bg-[#05100d]/85 border border-[#8adbb4]/35 font-mono-num text-[11px] font-bold text-[#a3ecc8] whitespace-nowrap"
                  >
                    COM R{comRating}
                  </span>
                </div>

                <div className="relative z-10 mt-1.5 sm:mt-4 w-full flex items-center justify-between gap-2 pt-1.5 sm:pt-2.5 border-t border-[#9ad6ba]/20">
                  <span className="text-xs font-extrabold tracking-wide text-[#a3ecc8] group-hover:text-[#f4fbf7] transition-colors">
                    {savedComMatch
                      ? `保存中(第${savedComMatch.round}局)のため新規開始不可`
                      : 'すぐに対戦する'}
                  </span>
                  <span className="btn-bankara-brass-dark w-8 h-8 rounded-md flex items-center justify-center shrink-0">
                    <ChevronRight className="relative z-10 w-4 h-4 text-[#9ef0c8] stroke-[2.5]" />
                  </span>
                </div>
              </button>
            </div>
          </div>

          {/* RIGHT 4-COL: Compact Gacha Window, Collapsible Ranking Toggle, History & AI Strategy Lab */}
          <div className="lg:col-span-4 flex flex-col gap-2 sm:gap-3.5">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-1 gap-1.5 sm:gap-2.5 shrink-0">
              <button
                type="button"
                data-testid="open-gacha-page"
                onClick={() => (onOpenGacha ? onOpenGacha() : onNavigate('gacha'))}
                className="btn-bankara-iron min-h-[46px] sm:min-h-[54px] px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg border-[#e1bc70]/55 flex items-center justify-between gap-1.5 sm:gap-3 text-left shrink-0 cursor-pointer"
              >
                <div className="relative z-10 flex items-center gap-2 min-w-0">
                  <Sparkles className="w-4 h-4 text-[#f4d78e] shrink-0" />
                  <div className="min-w-0">
                    <span className="block text-[11px] sm:text-xs lg:text-sm font-extrabold tracking-wide text-[#f6efe0] leading-tight">
                      ガチャ・スタンプ・演出
                    </span>
                    {profile && (
                      <span className="block sm:hidden font-mono-num text-[10px] font-bold text-[#83e3b4] leading-tight">
                        {wallet?.points ?? 0}pt
                      </span>
                    )}
                  </div>
                </div>
                <div className="relative z-10 flex items-center gap-1.5 shrink-0">
                  {profile && (
                    <span className="hidden sm:inline font-mono-num text-[11px] font-bold text-[#83e3b4]">
                      {wallet?.points ?? 0}pt
                    </span>
                  )}
                  <ChevronRight className="w-4 h-4 text-[#f4d78e]" />
                </div>
              </button>

              <button
                type="button"
                data-testid="toggle-leaderboard-btn"
                aria-expanded={rankingOpen}
                onClick={() => setRankingOpen(v => !v)}
                className="btn-bankara-iron min-h-[46px] sm:min-h-[54px] px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg border-[#e1bc70]/45 flex items-center justify-between gap-1.5 sm:gap-3 text-left shrink-0 cursor-pointer"
              >
                <div className="relative z-10 flex items-center gap-2 min-w-0">
                  <Trophy className="w-4 h-4 text-[#f4d78e] shrink-0" />
                  <span className="text-[11px] sm:text-xs lg:text-sm font-extrabold tracking-wide text-[#f6efe0] leading-tight">
                    ランキング
                  </span>
                </div>
                <ChevronRight className="relative z-10 w-4 h-4 text-[#f4d78e] shrink-0" />
              </button>

              <button
                type="button"
                data-testid="open-extra-menu"
                onClick={() => onNavigate('past-games')}
                className="btn-bankara-iron min-h-[46px] sm:min-h-[54px] px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg border-[#b89450]/45 flex items-center justify-between gap-1.5 sm:gap-3 text-left shrink-0 cursor-pointer"
              >
                <div className="relative z-10 flex items-center gap-2 min-w-0">
                  <History className="w-4 h-4 text-[#e0b862] shrink-0" />
                  <span className="text-[11px] sm:text-xs lg:text-sm font-extrabold tracking-wide text-[#f6efe0] leading-tight">
                    戦績・対局履歴
                  </span>
                </div>
                <ChevronRight className="relative z-10 w-4 h-4 text-[#e0b862] shrink-0" />
              </button>

              <button
                type="button"
                data-testid="open-strategy-lab"
                onClick={() => onNavigate('strategy')}
                className="btn-bankara-iron min-h-[46px] sm:min-h-[54px] px-2.5 sm:px-4 py-1.5 sm:py-2 rounded-lg border-[#83e3b4]/35 flex items-center justify-between gap-1.5 sm:gap-3 text-left shrink-0 cursor-pointer"
              >
                <div className="relative z-10 flex items-center gap-2 min-w-0">
                  <Cpu className="w-4 h-4 text-[#83e3b4] shrink-0" />
                  <span className="text-[11px] sm:text-xs lg:text-sm font-extrabold tracking-wide text-[#f6efe0] leading-tight">
                    AI戦略ラボ
                  </span>
                </div>
                <ChevronRight className="relative z-10 w-4 h-4 text-[#83e3b4] shrink-0" />
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* Collapsible Leaderboard Modal / Drawer (Lazy-subscribes only when opened) */}
      {rankingOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ランキング"
          data-testid="leaderboard-modal"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center pt-[calc(0.75rem+var(--safe-top))] pb-[calc(0.75rem+var(--safe-bottom))] pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))] sm:pt-[calc(1rem+var(--safe-top))] sm:pb-[calc(1rem+var(--safe-bottom))] sm:pl-[calc(1rem+var(--safe-left))] sm:pr-[calc(1rem+var(--safe-right))]"
          onClick={() => setRankingOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="game-panel-surface w-full max-w-lg max-h-[min(84dvh,calc(100dvh-var(--safe-top)-var(--safe-bottom)-1.5rem))] rounded-2xl border border-[#e1bc70]/50 bg-[#071813] flex flex-col overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#d4aa58]/25 bg-[#06120f]">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#f4d78e]" />
                <h2 className="text-sm sm:text-base font-extrabold text-[#fbf6ea]">ランキング</h2>
              </div>
              <div className="flex items-center gap-3">
                {leaders.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAllLeaders(v => !v)}
                    className="min-h-[36px] px-2 text-xs font-bold text-[#e1bc70] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    {showAllLeaders ? '上位6名' : `全${leaders.length}名`}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="close-leaderboard-btn"
                  onClick={() => setRankingOpen(false)}
                  className="min-h-[40px] min-w-[40px] px-2.5 py-1 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-xs font-bold text-[#dce7e1] inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  閉じる
                </button>
              </div>
            </div>

            <div className="flex-1 p-3.5 overflow-y-auto emerald-scroll">
              {rankingLoading && leaders.length === 0 ? (
                <div className="min-h-[140px] flex items-center justify-center text-xs text-[#9cb5a9]">
                  読み込み中...
                </div>
              ) : displayedLeaders.length === 0 ? (
                <div className="min-h-[140px] flex items-center justify-center text-xs text-[#849b90]">
                  ランキング記録なし
                </div>
              ) : (
                <div className="space-y-1.5">
                  {displayedLeaders.map((u, idx) => {
                    const rankColor =
                      idx === 0
                        ? 'text-[#f8dc8c]'
                        : idx === 1
                          ? 'text-[#dce6ec]'
                          : idx === 2
                            ? 'text-[#e3a87b]'
                            : 'text-[#8aa296]';
                    return (
                      <div
                        key={u.uid}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#07110e]/90 border border-[#d4aa58]/14 shadow-[inset_0_1px_0_rgba(255,240,195,0.06)]"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className={`font-mono-num text-xs font-bold w-5 text-center shrink-0 ${rankColor}`}>
                            {idx + 1}
                          </span>
                          {u.photoURL ? (
                            <img
                              src={u.photoURL}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-6 h-6 rounded-full object-cover border border-[#d4aa58]/35 shrink-0"
                            />
                          ) : (
                            <span className="w-6 h-6 rounded-full bg-[#122620] border border-white/12 flex items-center justify-center shrink-0">
                              <User className="w-3 h-3 text-[#9eb5a9]" />
                            </span>
                          )}
                          <span className="text-xs font-bold text-[#f3f5ef] truncate">
                            {u.displayName}
                          </span>
                          {u.dorm && (
                            <span className="text-[11px] text-[#839c90] truncate hidden sm:inline">
                              · {u.dorm}
                            </span>
                          )}
                        </div>
                        <span className="font-mono-num text-xs font-bold text-[#f4d78e] shrink-0">
                          {u.rating}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

