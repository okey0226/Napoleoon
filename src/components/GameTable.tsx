import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Layers,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  ScrollText,
  Trophy,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import {
  SUITS,
  RANKS,
  FACE,
  DEFAULT_CALL_CARD,
  defaultStrategy,
  getDefaultAuctionBid,
  getNextAuctionBid,
  legalCardsFor,
  sortHand,
  sortFaceCards,
  appendMatchEliteTrophy,
  buildPeakTrophyCandidate,
  computePeakAxisEvaluation,
  computePeakStandings,
  computeSoloHighBidBonuses,
  formatPeakAxisDisplayText,
  isElitePeakTrophy,
  updateMatchPeakTrophy,
  validateHand10CardIds,
} from '../game/constants.ts';
import type { BidSuit, Card, PeakRoundInput, Rank, StrategyParams, Suit } from '../game/constants.ts';
import {
  createMatchState,
  dealRound,
  applyGreenRedraw,
  confirmAllLast,
  answerAppeal,
  applyAuctionAction,
  applyDiscard,
  returnToDiscard,
  returnToAuction,
  applyDeputyCall,
  applyPlayCard,
  advanceAfterTrick,
  startNextRound,
  declareEarlyWin,
  isSoloForced,
  isValidAuctionBid,
  computeAllLastSummary,
} from '../game/engine.ts';
import type { AllLastConfirmState, MatchState } from '../game/engine.ts';
import {
  buildBotPlaySafeContract,
  buildViewerSafeContract,
  computePublicNapPointRange,
  formatDeclarationDisplay,
} from '../game/all-last-contract.ts';
import {
  AUCTION_IDLE_SECONDS,
  hasMatchTimeLimit,
  computeTurnTimerState,
  computeAuctionIdleRemaining,
  computeComAuctionDelayMs,
} from '../game/timers.ts';
import type { TurnTimerDisplay, AuctionIdleDisplay } from '../game/timers.ts';
import {
  determineRole,
  decideNextBid,
  chooseDiscard,
  chooseNapoleonCall,
  chooseCardToPlay,
  chooseCardWithMCTS,
  canDeclareWin,
  winningEntry,
  extractReceivedSignals,
  strongestSuit,
} from '../game/ai-tactics.ts';
import {
  AUCTION_BID_COOLDOWN_MS,
  buildRoundRecordKey,
  classifyAuctionBid,
  extractActionCardId,
  isAuctionBidLocked,
  resolveFriendSeatReadyDisplay,
  type FriendNextRoundReadyView,
} from '../game/online-room-utils.ts';
import {
  computeComAbandonRatingChange,
  computeExternalMatchRating,
  computeHighBidBonusDeltas,
  type RoundRatingRecord,
} from '../game/external-rating.ts';
import { buildMatchRatingTimeline, buildMatchResultRows, formatSignedInt } from '../game/rating-detail.ts';
import { mergePlayShardResults, type PlayShardResult } from '../game/ai-superhuman.ts';
import type { GameLogItem, OnlineGameSession, PastGameRecord, PastGameRoundRecord, PeakTrophyRecord, RoleKey, UserProfile } from '../types/app.ts';
import type { RematchPublicView } from '../game/rematch.ts';
import { PlayingCard } from './PlayingCard.tsx';
import { StampArtwork } from './stampImages.tsx';
import { VictoryMotion, type VictoryMotionPayload } from './VictoryMotion.tsx';
import {
  EffectCutIn,
  type TableEffectCutInPayload,
} from './EffectCutIn.tsx';
import { RoleCardEffect } from './RoleCardEffect.tsx';
import {
  ROLE_CARD_EFFECT_DURATION_MS,
  diffRoleCardEffect,
  type RoleCardEffectTrigger,
  type RoleCardTableSnapshot,
} from '../utils/roleCardEffect.ts';
import type { PublicPlayerCosmetics } from '../utils/onlineCosmetics.ts';
import { isCosmeticSlotItem } from '../utils/stampShop.ts';
import { PeakRankingView } from './PeakRankingView.tsx';
import { MatchRatingDetailPanel } from './MatchRatingDetailPanel.tsx';
import { soundFX } from '../utils/sound.ts';
import { diffTableSoundEvents, type TableSoundSnapshot } from '../utils/onlineSoundEvents.ts';
import {
  FREE_STAMP_IDS,
  STAMP_COOLDOWN_MS,
  computePublicFaceTracker,
  findBankaraStamp,
  type BankaraStamp,
} from '../utils/rankedHelpers.ts';
import {
  clearComMatchSave,
  COM_MATCH_SAVE_KEY,
  createComMatchId,
  loadComMatchSave,
  sanitizeRestoredMatchState,
  saveComMatchSave,
  type ComMatchSavePayload,
} from '../utils/comMatchSave.ts';
import type { RoundLearningSample } from '../game/ai-self-learn.ts';
import { FriendChatPanel } from './FriendChatPanel.tsx';
import {
  countUnreadFriendChatMessages,
  type FriendChatMessage,
} from '../utils/friendChat.ts';
import {
  canConfirmPendingDeclaration,
  shouldRequireDeclarationConfirm,
  type PendingAuctionDeclaration,
} from '../utils/auctionConfirm.ts';

export interface EquippedTableCosmetics {
  victoryMotionId?: string | null;
  bidCutinId?: string | null;
  deputyRevealId?: string | null;
  roleCardEffectId?: string | null;
}

interface GameTableProps {
  mode: 'com' | 'online';
  profile: UserProfile | null;
  comRating?: number;
  isOnline: boolean;
  wsConnected: boolean;
  onlineSession: OnlineGameSession | null;
  initialComSave?: ComMatchSavePayload | null;
  rematchState?: RematchPublicView | null;
  aiWeights: StrategyParams;
  muted: boolean;
  stampLoadoutIds?: readonly string[];
  equippedCosmetics?: EquippedTableCosmetics;
  lastEarnedRewardPoints?: { matchKey: string; points: number } | null;
  onToggleMute: () => void;
  onOpenRules: () => void;
  onOpenLogs: () => void;
  onAddLog: (round: number, text: string) => void;
  onSavePastGame: (rec: PastGameRecord) => void;
  onComRoundLearned?: (sample: RoundLearningSample) => void;
  onComSaveChange?: () => void;
  onPauseCom?: () => void;
  onRequeueRanked: () => void;
  onReturnLobby: () => void;
  onToggleRematchReady?: (ready: boolean) => void;
  onRematchStartNow?: () => void;
  onPauseFriend?: () => void;
  onLeave: () => void;
  friendChatMessages?: readonly FriendChatMessage[];
  friendChatSelfId?: string | null;
  onSendFriendChat?: (text: string) => boolean;
}

const SEAT_COLORS = ['#79dfb7', '#ff9e82', '#83bdff', '#c9a4ff', '#f0ce70'];

const PHASE_LABELS: Record<string, string> = {
  prep: '準備中',
  'green-prompt': '配り直し確認',
  'all-last-confirm': 'オーラス確認',
  'appeal-offer': 'アピール確認',
  'appeal-response': 'アピール回答',
  auction: '競り',
  discard: '浮き札交換',
  call: '副官指名',
  play: 'カードプレイ',
  'trick-end': 'トリック解決',
  'round-result': '局結果',
  result: '最終結果',
  redeal: '配り直し',
};

// Clockwise relative positioning for 5 players around felt (relative seat 0 = always bottom-center)
function getSeatPositionClass(relSeat: number, isPlayLayout: boolean): string {
  if (isPlayLayout) {
    switch (relSeat) {
      case 0: return 'bottom-0.5 sm:bottom-2 left-1/2 -translate-x-1/2';
      case 1: return 'bottom-[18%] sm:bottom-[22%] left-1 sm:left-3';
      case 2: return 'top-[1%] sm:top-[8%] left-1 sm:left-4';
      case 3: return 'top-[1%] sm:top-[8%] right-1 sm:right-4';
      case 4: return 'bottom-[18%] sm:bottom-[22%] right-1 sm:right-3';
      default: return 'bottom-0.5 sm:bottom-2 left-1/2 -translate-x-1/2';
    }
  }
  switch (relSeat) {
    case 0: return 'bottom-0.5 sm:bottom-2 left-1/2 -translate-x-1/2';
    case 1: return 'top-[12%] sm:top-auto sm:bottom-[24%] left-1 sm:left-3';
    case 2: return 'top-[0.5%] sm:top-[6%] left-1 sm:left-4';
    case 3: return 'top-[0.5%] sm:top-[6%] right-1 sm:right-4';
    case 4: return 'top-[12%] sm:top-auto sm:bottom-[24%] right-1 sm:right-3';
    default: return 'bottom-0.5 sm:bottom-2 left-1/2 -translate-x-1/2';
  }
}

function getTrickCardPositionClass(relSeat: number): string {
  switch (relSeat) {
    case 0: return 'left-1/2 top-[67%] sm:top-[69%] -translate-x-1/2 -translate-y-1/2';
    case 1: return 'left-[30%] sm:left-[31%] top-[51%] sm:top-[56%] -translate-x-1/2 -translate-y-1/2';
    case 2: return 'left-[34%] sm:left-[34%] top-[28%] sm:top-[30%] -translate-x-1/2 -translate-y-1/2';
    case 3: return 'left-[66%] sm:left-[66%] top-[28%] sm:top-[30%] -translate-x-1/2 -translate-y-1/2';
    case 4: return 'left-[70%] sm:left-[69%] top-[51%] sm:top-[56%] -translate-x-1/2 -translate-y-1/2';
    default: return 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2';
  }
}

export function GameTable({
  mode,
  profile,
  comRating,
  isOnline,
  wsConnected,
  onlineSession,
  initialComSave = null,
  rematchState = null,
  aiWeights,
  muted,
  stampLoadoutIds,
  equippedCosmetics,
  lastEarnedRewardPoints = null,
  onToggleMute,
  onOpenRules,
  onOpenLogs,
  onAddLog,
  onSavePastGame,
  onComRoundLearned,
  onComSaveChange,
  onPauseCom,
  onRequeueRanked,
  onReturnLobby,
  onToggleRematchReady,
  onRematchStartNow,
  onPauseFriend,
  onLeave,
  friendChatMessages = [],
  friendChatSelfId = null,
  onSendFriendChat,
}: GameTableProps) {
  const isFriendOnline = mode === 'online' && onlineSession?.mode === 'friend';
  const [fastMode, setFastMode] = useState(false);
  const [quickPlay, setQuickPlay] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nap_quick_play') === '1';
    } catch {
      return false;
    }
  });
  const [localOnline, setLocalOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const [hadOfflineDisconnect, setHadOfflineDisconnect] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [peakRankingOpen, setPeakRankingOpen] = useState(false);
  const [stampMenuOpen, setStampMenuOpen] = useState(false);
  const [friendChatOpen, setFriendChatOpen] = useState(false);
  const [friendChatLastReadId, setFriendChatLastReadId] = useState<number>(() =>
    friendChatMessages.length > 0 ? friendChatMessages[friendChatMessages.length - 1].id : 0,
  );
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [seatStamps, setSeatStamps] = useState<Record<number, { stampId: string; stamp: BankaraStamp; name: string; at: number }>>({});
  const [activeStampCutIn, setActiveStampCutIn] = useState<{
    stampId: string;
    stamp: BankaraStamp;
    seat: number;
    name: string;
    at: number;
  } | null>(null);
  const [stampCooldownUntil, setStampCooldownUntil] = useState<number>(0);
  const [activeVictoryMotion, setActiveVictoryMotion] = useState<VictoryMotionPayload | null>(null);
  const [activeEffectCutIn, setActiveEffectCutIn] = useState<TableEffectCutInPayload | null>(null);
  const [activeRoleCardEffect, setActiveRoleCardEffect] = useState<RoleCardEffectTrigger | null>(null);
  const roleCardTimerRef = useRef<number | null>(null);

  const skipVictoryMotion = useCallback(() => setActiveVictoryMotion(null), []);
  const skipEffectCutIn = useCallback(() => setActiveEffectCutIn(null), []);

  const clearRoleCardEffect = useCallback(() => {
    if (roleCardTimerRef.current !== null) {
      window.clearTimeout(roleCardTimerRef.current);
      roleCardTimerRef.current = null;
    }
    setActiveRoleCardEffect(null);
  }, []);

  const triggerRoleCardEffect = useCallback((payload: RoleCardEffectTrigger) => {
    if (roleCardTimerRef.current !== null) {
      window.clearTimeout(roleCardTimerRef.current);
      roleCardTimerRef.current = null;
    }
    setActiveRoleCardEffect(payload);
    roleCardTimerRef.current = window.setTimeout(() => {
      roleCardTimerRef.current = null;
      setActiveRoleCardEffect(prev => (prev && prev.key === payload.key ? null : prev));
    }, ROLE_CARD_EFFECT_DURATION_MS);
  }, []);

  useEffect(() => () => {
    if (roleCardTimerRef.current !== null) {
      window.clearTimeout(roleCardTimerRef.current);
      roleCardTimerRef.current = null;
    }
  }, []);

  const effectiveLoadoutIds = useMemo(
    () => (stampLoadoutIds !== undefined ? stampLoadoutIds : FREE_STAMP_IDS).slice(0, 4),
    [stampLoadoutIds],
  );
  const loadoutEntries = useMemo(
    () =>
      effectiveLoadoutIds
        .map(rawId => {
          const stamp = findBankaraStamp(rawId);
          return stamp ? { rawId, stamp } : null;
        })
        .filter((entry): entry is { rawId: string; stamp: BankaraStamp } => entry !== null),
    [effectiveLoadoutIds],
  );

  const effectiveComRating = comRating ?? profile?.comRating ?? 1000;
  const effectiveOnline = isOnline && localOnline;

  useEffect(() => {
    if (!effectiveOnline) {
      setHadOfflineDisconnect(true);
    }
  }, [effectiveOnline]);

  useEffect(() => {
    const handleNetworkChange = () => {
      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
      setLocalOnline(onlineNow);
      if (!onlineNow) setHadOfflineDisconnect(true);
    };
    window.addEventListener('online', handleNetworkChange);
    window.addEventListener('offline', handleNetworkChange);
    return () => {
      window.removeEventListener('online', handleNetworkChange);
      window.removeEventListener('offline', handleNetworkChange);
    };
  }, []);

  const toggleQuickPlay = () => {
    setQuickPlay(prev => {
      const next = !prev;
      try {
        localStorage.setItem('nap_quick_play', next ? '1' : '0');
      } catch {}
      return next;
    });
  };

  const triggerStampDisplay = useCallback((seat: number, name: string, stampId: string, stamp: BankaraStamp, stampAt: number) => {
    soundFX.playBankaraStamp(stamp);
    setSeatStamps(prev => ({ ...prev, [seat]: { stampId, stamp, name, at: stampAt } }));
    setActiveStampCutIn({ stampId, stamp, seat, name, at: stampAt });
    setTimeout(() => {
      setSeatStamps(prev => {
        if (prev[seat]?.at !== stampAt) return prev;
        const next = { ...prev };
        delete next[seat];
        return next;
      });
      setActiveStampCutIn(prev => (prev && prev.at === stampAt ? null : prev));
    }, 1450);
  }, []);

  // Receive online table stamps broadcast via WebSocket
  useEffect(() => {
    const onStamp = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!d || typeof d.seat !== 'number') return;
      const rawId = typeof d.stampId === 'string' && d.stampId ? d.stampId : d.text;
      const stamp = findBankaraStamp(rawId);
      if (!stamp) return;
      const resolvedId = typeof d.stampId === 'string' && d.stampId ? d.stampId : stamp.id;
      const stampAt = Number(d.at) || Date.now();
      const senderName = typeof d.name === 'string' && d.name ? d.name : `P${d.seat + 1}`;
      triggerStampDisplay(d.seat, senderName, resolvedId, stamp, stampAt);
    };
    window.addEventListener('nap-ws-stamp', onStamp);
    return () => window.removeEventListener('nap-ws-stamp', onStamp);
  }, [triggerStampDisplay]);

  // Clear stamp cooldown button state automatically
  useEffect(() => {
    if (!stampCooldownUntil) return;
    const rem = stampCooldownUntil - Date.now();
    if (rem <= 0) {
      setStampCooldownUntil(0);
      return;
    }
    const timer = setTimeout(() => setStampCooldownUntil(0), rem + 20);
    return () => clearTimeout(timer);
  }, [stampCooldownUntil]);

  // 友人戦限定チャット：新規対局開始時は初期状態で閉じ、既読IDを最新へ揃える
  useEffect(() => {
    setFriendChatOpen(false);
    const maxId = friendChatMessages.length > 0 ? friendChatMessages[friendChatMessages.length - 1].id : 0;
    setFriendChatLastReadId(maxId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlineSession?.matchId]);

  useEffect(() => {
    if (!friendChatOpen) return;
    const maxId = friendChatMessages.length > 0 ? friendChatMessages[friendChatMessages.length - 1].id : 0;
    if (maxId > friendChatLastReadId) {
      setFriendChatLastReadId(maxId);
    }
  }, [friendChatOpen, friendChatMessages, friendChatLastReadId]);

  const friendChatUnreadCount = useMemo(
    () =>
      isFriendOnline && !friendChatOpen
        ? countUnreadFriendChatMessages(friendChatMessages, friendChatLastReadId, friendChatSelfId)
        : 0,
    [isFriendOnline, friendChatOpen, friendChatMessages, friendChatLastReadId, friendChatSelfId],
  );

  const isPreviewMode = useMemo(() => {
    try {
      return typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('preview');
    } catch {
      return false;
    }
  }, []);

  const restoredComOnMountRef = useRef<ComMatchSavePayload | null>(initialComSave ?? null);

  const [comState, setComState] = useState<MatchState>(() => {
    if (initialComSave) {
      return sanitizeRestoredMatchState(initialComSave.matchState);
    }
    let base = createMatchState(
      [profile?.id || 'あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'],
      [false, true, true, true, true],
    );
    try {
      const preview = new URLSearchParams(window.location.search).get('preview');
      if (preview === 'all-last' || preview === 'all-last-same' || preview === 'all-last-tied' || preview === 'playoff') {
        const scores =
          preview === 'playoff'
            ? [0, -2, 2, -2, 2]
            : preview === 'all-last-tied'
              ? [-10, -10, 0, 10, 10]
              : preview === 'all-last-same'
                ? [-4, -1, 0, 2, 3]
                : [-14, -4, 6, 6, 6];
        base = dealRound({
          ...base,
          round: 10,
          mult: 1,
          playoff: preview === 'playoff',
          playoffCount: preview === 'playoff' ? 1 : 0,
          matchScores: scores,
        });
        if (base.phase === 'green-prompt') base = applyGreenRedraw(base, false);
      } else if (preview === 'discard') {
        if (base.phase === 'green-prompt') base = applyGreenRedraw(base, false);
        base = applyAuctionAction(base, 0, { type: 'bid', num: 13, suit: '♠', solo: false });
        for (const s of [1, 2, 3, 4, 0]) {
          base = applyAuctionAction(base, s, { type: 'approve' });
        }
      } else if (preview === 'result' || preview === 'result-playoff') {
        const isPlayoffPreview = preview === 'result-playoff';
        const dealt = dealRound({ ...base, round: 10, mult: 1 });
        const previewSpecs: Array<{
          round: number;
          nap: number;
          deputy: number;
          solo: boolean;
          bid: number;
          suit: BidSuit;
          made: boolean;
          points: number;
          mult?: number;
          allLastReplay?: boolean;
        }> = isPlayoffPreview
          ? [
              { round: 1, nap: 0, deputy: 2, solo: false, bid: 14, suit: '♠', made: true, points: 15 },
              { round: 2, nap: 1, deputy: 3, solo: false, bid: 13, suit: '♥', made: true, points: 13 },
              { round: 3, nap: 2, deputy: 4, solo: false, bid: 15, suit: '♣', made: false, points: 12 },
              { round: 4, nap: 0, deputy: 1, solo: false, bid: 16, suit: '♦', made: true, points: 17 },
              { round: 5, nap: 3, deputy: 0, solo: false, bid: 14, suit: '♠', made: true, points: 14 },
              { round: 6, nap: 4, deputy: 2, solo: false, bid: 13, suit: '♣', made: false, points: 11 },
              { round: 7, nap: 1, deputy: 1, solo: true, bid: 15, suit: '♠', made: true, points: 16 },
              { round: 8, nap: 2, deputy: 0, solo: false, bid: 14, suit: '♥', made: true, points: 15, mult: 2 },
              { round: 9, nap: 0, deputy: 3, solo: false, bid: 13, suit: '♣', made: false, points: 11 },
              { round: 10, nap: 0, deputy: 1, solo: false, bid: 13, suit: '♠', made: true, points: 14, allLastReplay: true },
              { round: 10, nap: 2, deputy: 4, solo: false, bid: 13, suit: '♥', made: true, points: 14 },
            ]
          : [
              { round: 1, nap: 0, deputy: 2, solo: false, bid: 14, suit: '♠', made: true, points: 15 },
              { round: 2, nap: 1, deputy: 3, solo: false, bid: 13, suit: '♥', made: true, points: 13 },
              { round: 3, nap: 2, deputy: 4, solo: false, bid: 15, suit: '♣', made: false, points: 12 },
              { round: 4, nap: 0, deputy: 1, solo: false, bid: 16, suit: '♦', made: true, points: 17 },
              { round: 5, nap: 3, deputy: 0, solo: false, bid: 14, suit: '♠', made: true, points: 14 },
              { round: 6, nap: 4, deputy: 2, solo: false, bid: 13, suit: '♣', made: false, points: 11 },
              { round: 7, nap: 1, deputy: 1, solo: true, bid: 15, suit: '♠', made: true, points: 16 },
              { round: 8, nap: 2, deputy: 0, solo: false, bid: 14, suit: '♥', made: true, points: 15, mult: 2 },
              { round: 9, nap: 0, deputy: 3, solo: false, bid: 15, suit: '♠', made: true, points: 16 },
              { round: 10, nap: 0, deputy: 2, solo: false, bid: 15, suit: '♠', made: true, points: 16 },
            ];
        const cumScores = [0, 0, 0, 0, 0];
        const previewRounds: RoundRatingRecord[] = previewSpecs.map(sp => {
          const mult = sp.mult ?? 1;
          const unit = (sp.bid - 12) * mult * (sp.round >= 10 ? 2 : 1);
          const sign = sp.made ? 1 : -1;
          const sc = [0, 0, 0, 0, 0];
          sc[sp.nap] = sign * unit * (sp.solo ? 4 : 2);
          if (sp.solo) {
            for (let s = 0; s < 5; s++) {
              if (s !== sp.nap) sc[s] = -sign * unit;
            }
          } else {
            sc[sp.deputy] = sign * unit;
            for (let s = 0; s < 5; s++) {
              if (s !== sp.nap && s !== sp.deputy) sc[s] = -sign * unit;
            }
          }
          for (let s = 0; s < 5; s++) cumScores[s] += sc[s];
          const declarationDeltas = computeHighBidBonusDeltas({
            nap: sp.nap,
            deputy: sp.deputy,
            solo: sp.solo,
            bid: sp.bid,
            made: sp.made,
            allTakeLoss: false,
          });
          return {
            round: sp.round,
            nap: sp.nap,
            deputy: sp.deputy,
            solo: sp.solo,
            bid: sp.bid,
            suit: sp.suit,
            made: sp.made,
            points: sp.points,
            allTakeLoss: false,
            mult,
            scoreChanges: sc,
            allLastReplay: Boolean(sp.allLastReplay),
            declarationDeltas,
            blunderDeltas: [0, 0, 0, 0, 0],
            blunders: [],
          };
        });
        const previewRatingChanges = computeExternalMatchRating(cumScores, [], { rounds: previewRounds });
        const lastRound = previewRounds[previewRounds.length - 1];
        const emptySuitCounts = { '♠': 0, '♥': 0, '♦': 0, '♣': 0 };
        const roundHands = dealt.players.map((pl, idx) => ({
          seat: idx,
          role: idx === 0 ? 'ナポレオン' : idx === 2 ? '副官' : '連合軍',
          cards: pl.hand.slice(0, 10).map(c => ({ ...c, played: true })),
        }));
        const roundTrickLogs = Array.from({ length: 10 }, (_, tIdx) => {
          const leadSeat = tIdx % 5;
          const winner = tIdx % 2 === 0 ? 0 : 1;
          const plays = dealt.players.map((pl, sIdx) => ({
            seat: sIdx,
            card: pl.hand[tIdx] ?? dealt.kitty[0],
          }));
          return {
            trickNo: tIdx,
            leadSeat,
            winner,
            leadSuit: (plays[leadSeat]?.card.suit ?? '♠') as Suit,
            winSuit: (plays[winner]?.card.suit ?? '♠') as Suit,
            faceCount: tIdx % 3 === 0 ? 2 : 1,
            plays,
          };
        });
        base = {
          ...dealt,
          phase: 'result',
          round: 10,
          notice: isPlayoffPreview ? '全11局（プレーオフ含む）が終了しました。' : '全10局が終了しました。',
          matchScores: cumScores,
          matchRatingRounds: previewRounds,
          players: dealt.players.map((pl, idx) => ({ ...pl, score: cumScores[idx] })),
          lastResult: {
            round: 10,
            made: true,
            points: 16,
            bid: 15,
            suit: '♠',
            solo: false,
            nap: 0,
            deputy: 2,
            unit: 6,
            mult: 1,
            allianceKittyPoints: 1,
            scoreChanges: lastRound.scoreChanges ?? [0, 0, 0, 0, 0],
            matchScores: cumScores,
            playerPoints: [8, 2, 8, 1, 1],
            tricksWonBySeat: [4, 1, 3, 1, 1],
            tricksByWinSuitBySeat: Array.from({ length: 5 }, () => ({ ...emptySuitCounts })),
            tricksByLeadSuitBySeat: Array.from({ length: 5 }, () => ({ ...emptySuitCounts })),
            totalTricks: 10,
            replayAllLast: false,
            allTakeLoss: false,
            playoff: false,
            playoffCount: isPlayoffPreview ? 1 : 0,
            isMatchOver: true,
            declarationDeltas: lastRound.declarationDeltas ?? [0, 0, 0, 0, 0],
            blunderDeltas: [0, 0, 0, 0, 0],
            blunders: [],
            ratingChanges: previewRatingChanges,
            placements: previewRatingChanges.map(rc => rc.placement),
            roundHands,
            roundTrickLogs,
          },
        };
      }
    } catch {}
    return base;
  });
  const [bidNum, setBidNum] = useState<number>(13);
  const [bidSuit, setBidSuit] = useState<BidSuit>('♠');
  const [pendingConfirmBid, setPendingConfirmBid] = useState<PendingAuctionDeclaration | null>(null);
  const auctionSubmitBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const confirmDialogWasOpenRef = useRef<boolean>(false);
  const confirmSubmitGuardRef = useRef<boolean>(false);
  const [discardSet, setDiscardSet] = useState<Set<string>>(new Set());
  const [callSuit, setCallSuit] = useState<Suit>('♠');
  const [callRank, setCallRank] = useState<Rank>('A');
  const [selectedPlayCardId, setSelectedPlayCardId] = useState<string | null>(null);
  const [resultDetailOpen, setResultDetailOpen] = useState(false);
  const [resultDetailTab, setResultDetailTab] = useState<'rating' | 'hands' | 'tricks'>('hands');
  const roundHistoryRef = useRef<PastGameRoundRecord[]>(
    restoredComOnMountRef.current?.roundHistory ? restoredComOnMountRef.current.roundHistory.slice() : [],
  );
  const roundKeysRef = useRef<Set<string>>(
    new Set(restoredComOnMountRef.current?.roundKeys || []),
  );
  const recordedMatchRef = useRef(Boolean(restoredComOnMountRef.current?.recordedMatch));
  const learnedRoundKeyRef = useRef<string | null>(restoredComOnMountRef.current?.learnedRoundKey ?? null);
  const lastOnlineMatchIdRef = useRef<string | null>(null);
  const postDiscardMyHandRef = useRef<{ dealKey: string; hand: string[] } | null>(
    restoredComOnMountRef.current?.postDiscardMyHand ?? null,
  );
  const matchPeakTrophyRef = useRef<PeakTrophyRecord | undefined>(
    restoredComOnMountRef.current?.matchPeakTrophy ?? undefined,
  );
  const matchEliteTrophiesRef = useRef<PeakTrophyRecord[]>(
    restoredComOnMountRef.current?.matchEliteTrophies ? restoredComOnMountRef.current.matchEliteTrophies.slice() : [],
  );
  const eliteTrophyRoundKeysRef = useRef<Set<string>>(
    new Set(restoredComOnMountRef.current?.eliteTrophyRoundKeys || []),
  );
  const comMatchIdRef = useRef<string>(
    restoredComOnMountRef.current?.comMatchId || createComMatchId(),
  );
  const comRevisionRef = useRef<number>(
    restoredComOnMountRef.current?.revision ?? 0,
  );
  const comSavedAtRef = useRef<number>(
    restoredComOnMountRef.current?.savedAt ?? Date.now(),
  );
  const lastPersistedComStateRef = useRef<MatchState | null>(
    restoredComOnMountRef.current ? comState : null,
  );
  const [comSaveConflict, setComSaveConflict] = useState<string | null>(null);

  useEffect(() => {
    const mid = mode === 'online' ? (onlineSession?.matchId ?? null) : null;
    if (mid && mid !== lastOnlineMatchIdRef.current) {
      lastOnlineMatchIdRef.current = mid;
      roundHistoryRef.current = [];
      roundKeysRef.current.clear();
      recordedMatchRef.current = false;
      postDiscardMyHandRef.current = null;
      matchPeakTrophyRef.current = undefined;
      matchEliteTrophiesRef.current = [];
      eliteTrophyRoundKeysRef.current.clear();
    }
  }, [mode, onlineSession?.matchId]);

  const workerRef = useRef<Worker | null>(null);
  useEffect(() => {
    try {
      workerRef.current = new Worker(new URL('../game/ai-worker.ts', import.meta.url), { type: 'module' });
    } catch {
      workerRef.current = null;
    }
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  // Derive unified view state from COM local engine OR Online WebSocket snapshot
  const mySeat = mode === 'online' && onlineSession ? onlineSession.mySeat : 0;
  const viewState = useMemo(() => {
    if (mode === 'online' && onlineSession?.state) {
      const s = onlineSession.state;
      return {
        phase: s.phase as string,
        round: Number(s.round) || 1,
        dealSeq: Number(s.dealSeq) || 0,
        mult: Number(s.mult) || 1,
        notice: String(s.notice || ''),
        activeSeat: Number(s.activeSeat ?? s.active ?? 0),
        auctionIdleDeadline: Number(s.auctionIdleDeadline) || 0,
        deadline: Number(s.deadline) || 0,
        turnTimer: (s.turnTimer || null) as { seat: number; startedAt: number; freeSec: number; bankSec: number } | null,
        players: (s.players || []).map((p: any, idx: number) => ({
          seat: idx,
          name: String(p.name || p.username || `P${idx}`),
          rating: typeof p.rating === 'number' ? p.rating : null,
          bot: !!p.bot,
          disconnected: !!p.disconnected,
          abandoned: !!p.abandoned,
          handCount: Number(p.handCount ?? 0),
          points: Number(p.points ?? 0),
          score: Number((s.matchScores || [])[idx] ?? 0),
          approved: !!p.approved,
          role: String(p.role || ''),
          takenFaceCards: sortFaceCards((p.takenFaceCards || []) as Card[]),
          cosmetics: (p.cosmetics ?? null) as PublicPlayerCosmetics | null,
        })) as Array<{
          seat: number;
          name: string;
          rating: number | null;
          bot: boolean;
          disconnected: boolean;
          abandoned: boolean;
          handCount: number;
          points: number;
          score: number;
          approved: boolean;
          role: string;
          takenFaceCards: Card[];
          cosmetics: PublicPlayerCosmetics | null;
        }>,
        playedCards: (s.playedCards || []) as Array<{ id: string; suit: Suit; rank: Rank }>,
        kitty: (s.kitty || []) as Card[],
        openKitty: (s.openKitty || []) as Card[],
        discardedKitty: (s.discardedKitty || []) as Card[],
        soloForced: Boolean(s.soloForced),
        canDeclareWin: Boolean(s.canDeclareWin),
        revealedKitty: sortFaceCards((s.revealedKitty || []) as Card[]),
        allianceKittyPoints: Number(s.allianceKittyPoints) || 0,
        auction: s.auction ? {
          ...s.auction,
          bidLockMs: Number(s.auction.bidLockMs) || 0,
          lastBidSeat: typeof s.auction.lastBidSeat === 'number' ? s.auction.lastBidSeat : -1,
          activeMask: Array.isArray(s.auction.active)
            ? (typeof s.auction.active[0] === 'boolean'
              ? s.auction.active
              : [0, 1, 2, 3, 4].map(i => s.auction.active.includes(i)))
            : [true, true, true, true, true],
        } : null,
        appeal: s.appeal,
        appealInfo: s.appealInfo || '',
        allLastConfirm: (s.allLastConfirm || null) as AllLastConfirmState | null,
        nextRoundReady: (s.nextRoundReady || null) as FriendNextRoundReadyView | null,
        voids: (Array.isArray(s.voids) ? s.voids : [{}, {}, {}, {}, {}]) as Array<Record<string, boolean>>,
        contract: s.contract,
        trick: (s.trick || []) as Array<{ seat: number; card: Card }>,
        trickNo: Number(s.trickNo) || 0,
        lastTrickWinner: s.lastTrickWinner ?? null,
        myHand: sortHand([...((onlineSession.privateHand || []) as Card[])]),
        myLegalIds: new Set<string>(onlineSession.privateLegal || []),
        bidHistory: s.bidHistory || [],
        result: s.result || null,
        matchRatingRounds: Array.isArray(s.matchRatingRounds) ? s.matchRatingRounds : null,
        playoff: !!s.playoff,
        playoffCount: Number(s.playoffCount) || 0,
      };
    }

    if (mode === 'online') {
      return {
        phase: 'prep',
        round: 1,
        dealSeq: 0,
        mult: 1,
        notice: '対局に接続しています...',
        activeSeat: -1,
        auctionIdleDeadline: 0,
        deadline: 0,
        turnTimer: null as { seat: number; startedAt: number; freeSec: number; bankSec: number } | null,
        players: [] as Array<{
          seat: number;
          name: string;
          rating: number | null;
          bot: boolean;
          disconnected: boolean;
          abandoned: boolean;
          handCount: number;
          points: number;
          score: number;
          approved: boolean;
          role: string;
          takenFaceCards: Card[];
          cosmetics: PublicPlayerCosmetics | null;
        }>,
        playedCards: [] as Array<{ id: string; suit: Suit; rank: Rank }>,
        kitty: [] as Card[],
        openKitty: [] as Card[],
        discardedKitty: [] as Card[],
        soloForced: false,
        canDeclareWin: false,
        revealedKitty: [] as Card[],
        allianceKittyPoints: 0,
        auction: null,
        appeal: null,
        appealInfo: '',
        allLastConfirm: null as AllLastConfirmState | null,
        nextRoundReady: null as FriendNextRoundReadyView | null,
        voids: [{}, {}, {}, {}, {}] as Array<Record<string, boolean>>,
        contract: null,
        trick: [] as Array<{ seat: number; card: Card }>,
        trickNo: 0,
        lastTrickWinner: null,
        myHand: [] as Card[],
        myLegalIds: new Set<string>(),
        bidHistory: [] as any[],
        result: null,
        matchRatingRounds: null as any[] | null,
        playoff: false,
        playoffCount: 0,
      };
    }

    const c = comState.contract;
    const myHand = comState.players[0]?.hand || [];
    const viewerHoldsCall = !!(c?.call && myHand.some(x => x.id === c.call!.id));
    const isRoundSettled = comState.phase === 'round-result' || comState.phase === 'result';
    const myLegal = comState.phase === 'play' && comState.activeSeat === 0
      ? legalCardsFor(myHand, comState.trick, comState.trickNo).map(x => x.id)
      : [];

    return {
      phase: comState.phase,
      round: comState.round,
      dealSeq: comState.dealSeq ?? 0,
      mult: comState.mult,
      notice: comState.notice,
      activeSeat: comState.activeSeat,
      auctionIdleDeadline: 0,
      deadline: 0,
      turnTimer: null as { seat: number; startedAt: number; freeSec: number; bankSec: number } | null,
      players: comState.players.map((p, idx) => ({
        seat: p.seat,
        name: p.name,
        rating: idx === 0 ? effectiveComRating : null,
        bot: p.bot,
        disconnected: false,
        abandoned: false,
        handCount: p.hand.length,
        points: p.points,
        score: comState.matchScores[idx] ?? 0,
        approved: !!comState.auction?.approved[idx],
        role: c
          ? (c.nap === idx
            ? 'ナポレオン'
            : ((!c.revealedCall && !isRoundSettled) ? (idx === 0 && viewerHoldsCall ? '副官(秘密)' : '') : (!c.solo && c.deputy === idx ? '副官' : '連合軍')))
          : '',
        takenFaceCards: sortFaceCards(p.takenFaceCards),
        cosmetics: null as PublicPlayerCosmetics | null,
      })),
      playedCards: comState.playedCards.map(pc => ({ id: pc.id, suit: pc.suit, rank: pc.rank })),
      kitty: ['auction', 'appeal-offer', 'appeal-response'].includes(comState.phase) ? comState.kitty : [],
      openKitty: comState.openKitty || [],
      discardedKitty: comState.discardedKitty || [],
      soloForced: isSoloForced(comState),
      canDeclareWin: false,
      revealedKitty: ['play', 'trick-end', 'round-result', 'result'].includes(comState.phase)
        ? sortFaceCards(comState.discardedKitty.filter(k => FACE.includes(k.rank)))
        : [],
      allianceKittyPoints: comState.allianceKittyPoints,
      auction: comState.auction ? {
        high: comState.auction.high,
        minBid: comState.auction.minBid,
        approved: comState.auction.approved,
        activeMask: comState.auction.active,
        requiredBidSeat: comState.auction.requiredBidSeat,
        needsHumanConfirm: comState.auction.needsHumanConfirm,
        version: comState.auction.version,
        bidLockMs: comState.auction.bidLockUntil ? Math.max(0, comState.auction.bidLockUntil - Date.now()) : 0,
        lastBidSeat: comState.auction.lastBidSeat ?? -1,
      } : null,
      appeal: comState.appeal,
      appealInfo: comState.appeal?.info || '',
      allLastConfirm: comState.allLastConfirm,
      nextRoundReady: null as FriendNextRoundReadyView | null,
      voids: comState.voids.map(v => ({ ...v })),
      contract: c
        ? buildViewerSafeContract({
            contract: c,
            viewerSeat: 0,
            viewerHand: myHand,
            phase: comState.phase,
            round: comState.round,
            mult: comState.mult,
            matchScores: comState.matchScores,
          })
        : null,
      trick: comState.trick,
      trickNo: comState.trickNo,
      lastTrickWinner: comState.lastTrickWinner,
      myHand: sortHand([...myHand]),
      myLegalIds: new Set<string>(myLegal),
      bidHistory: comState.bidHistory,
      result: comState.lastResult,
      matchRatingRounds: comState.matchRatingRounds || [],
      playoff: comState.playoff,
      playoffCount: comState.playoffCount || 0,
    };
  }, [mode, onlineSession, comState, effectiveComRating]);

  // Snapshot the player's post-discard 10-card play hand at start of play phase
  useEffect(() => {
    if (viewState.phase === 'play' && viewState.myHand.length === 10) {
      const dealKey = `${viewState.round}:${viewState.dealSeq}`;
      if (postDiscardMyHandRef.current?.dealKey !== dealKey) {
        const ids = validateHand10CardIds(viewState.myHand);
        if (ids) {
          postDiscardMyHandRef.current = { dealKey, hand: ids };
        }
      }
    }
  }, [viewState.phase, viewState.myHand, viewState.round, viewState.dealSeq]);

  const completedRatingRounds = useMemo<PeakRoundInput[]>(() => {
    if (mode === 'com' && Array.isArray(viewState.matchRatingRounds)) {
      return viewState.matchRatingRounds.map((r: any) => ({
        round: r.round,
        nap: r.nap,
        deputy: r.deputy,
        solo: Boolean(r.solo),
        bid: r.bid,
        suit: r.suit,
        made: Boolean(r.made),
        points: r.points,
        allTakeLoss: Boolean(r.allTakeLoss),
      }));
    }
    if (Array.isArray(viewState.matchRatingRounds) && viewState.matchRatingRounds.length > 0) {
      return viewState.matchRatingRounds.map((r: any) => ({
        round: r.round,
        nap: r.nap,
        deputy: r.deputy,
        solo: Boolean(r.solo),
        bid: r.bid,
        suit: r.suit,
        made: Boolean(r.made),
        points: r.points,
        allTakeLoss: Boolean(r.allTakeLoss),
      }));
    }
    const seen = new Set<string>();
    const out: PeakRoundInput[] = [];
    for (const rd of roundHistoryRef.current) {
      const key = `${rd.round}:${rd.nap}:${rd.deputy}:${rd.num}:${rd.suit}:${rd.points}`;
      seen.add(key);
      out.push({
        round: rd.round,
        nap: rd.nap,
        deputy: rd.deputy,
        solo: Boolean(rd.solo),
        bid: rd.num,
        suit: rd.suit,
        made: Boolean(rd.made),
        points: rd.points,
        allTakeLoss: Boolean(rd.num < 20 && rd.points === 20),
      });
    }
    const cur = viewState.result;
    if ((viewState.phase === 'round-result' || viewState.phase === 'result') && cur) {
      const rNo = Number(cur.round) || viewState.round;
      const nap = typeof cur.nap === 'number' ? cur.nap : (viewState.contract?.nap ?? 0);
      const solo = Boolean(cur.solo);
      const deputy = typeof cur.deputy === 'number' ? cur.deputy : (solo ? nap : (viewState.contract?.deputy ?? nap));
      const bid = Number(cur.bid) || 13;
      const suit = cur.suit || '♠';
      const pts = Number(cur.points) || 0;
      const key = `${rNo}:${nap}:${deputy}:${bid}:${suit}:${pts}`;
      if (!seen.has(key)) {
        out.push({
          round: rNo,
          nap,
          deputy,
          solo,
          bid,
          suit,
          made: Boolean(cur.made),
          points: pts,
          allTakeLoss: Boolean(cur.allTakeLoss),
        });
      }
    }
    return out;
  }, [mode, viewState.matchRatingRounds, viewState.phase, viewState.result, viewState.round, viewState.contract]);

  const peakStandings = useMemo(() => {
    const base = computePeakStandings(completedRatingRounds, viewState.players.map(p => p.name));
    if (viewState.phase !== 'result' || !Array.isArray(viewState.result?.ratingChanges)) {
      return base;
    }
    return base.map(item => {
      const rc = viewState.result?.ratingChanges?.[item.seat];
      if (!rc) return item;
      return {
        ...item,
        peakRank: typeof rc.peakRank === 'number' ? rc.peakRank : item.peakRank,
        peakDelta: typeof rc.peakDelta === 'number' ? rc.peakDelta : item.peakDelta,
      };
    });
  }, [completedRatingRounds, viewState.players, viewState.phase, viewState.result]);
  const myCurrentPeak = useMemo(
    () => peakStandings.find(s => s.seat === mySeat) ?? null,
    [peakStandings, mySeat],
  );

  const fullRatingRounds = useMemo<RoundRatingRecord[]>(() => {
    if (Array.isArray(viewState.matchRatingRounds) && viewState.matchRatingRounds.length > 0) {
      return viewState.matchRatingRounds.map((r: any) => ({
        round: Number(r.round) || 1,
        nap: Number(r.nap) || 0,
        deputy: typeof r.deputy === 'number' ? r.deputy : (Number(r.nap) || 0),
        solo: Boolean(r.solo),
        bid: Number(r.bid) || 13,
        suit: (r.suit || '♠') as BidSuit,
        made: Boolean(r.made),
        points: Number(r.points) || 0,
        allTakeLoss: Boolean(r.allTakeLoss),
        ...(Array.isArray(r.declarationDeltas) ? { declarationDeltas: r.declarationDeltas } : {}),
        ...(Array.isArray(r.blunderDeltas) ? { blunderDeltas: r.blunderDeltas } : {}),
        ...(Array.isArray(r.blunders) ? { blunders: r.blunders } : {}),
        ...(typeof r.mult === 'number' ? { mult: r.mult } : {}),
        ...(Array.isArray(r.scoreChanges) ? { scoreChanges: r.scoreChanges } : {}),
        ...(r.allLastReplay ? { allLastReplay: true } : {}),
      }));
    }
    return completedRatingRounds.map((r, idx) => ({
      round: Number(r.round) || idx + 1,
      nap: r.nap,
      deputy: r.deputy,
      solo: Boolean(r.solo),
      bid: r.bid,
      suit: r.suit || '♠',
      made: Boolean(r.made),
      points: Number(r.points) || 0,
      allTakeLoss: Boolean(r.allTakeLoss),
    }));
  }, [viewState.matchRatingRounds, completedRatingRounds]);

  const matchResultRows = useMemo(() => {
    const scores = Array.isArray(viewState.result?.matchScores)
      ? viewState.result.matchScores
      : viewState.players.map(p => p.score);
    return buildMatchResultRows(
      viewState.players,
      scores,
      viewState.phase === 'result' && Array.isArray(viewState.result?.ratingChanges)
        ? viewState.result.ratingChanges
        : null,
      peakStandings,
      Array.isArray(viewState.result?.placements) ? viewState.result.placements : null,
    );
  }, [viewState.players, viewState.result, viewState.phase, peakStandings]);

  const matchRatingTimeline = useMemo(
    () => (viewState.phase === 'result' ? buildMatchRatingTimeline(fullRatingRounds, viewState.players.map(p => p.name)) : []),
    [viewState.phase, fullRatingRounds, viewState.players],
  );
  const totalPlayedRounds = Math.max(
    matchRatingTimeline.length,
    viewState.playoffCount > 0 ? 10 + viewState.playoffCount : viewState.round,
  );
  const endedWithPlayoff =
    viewState.phase === 'result' && (viewState.playoffCount > 0 || matchRatingTimeline.length > 10);

  const lastAuctionKeyRef = useRef<string>('');
  const [bidLockUntilMs, setBidLockUntilMs] = useState<number>(0);
  const [bidLockNow, setBidLockNow] = useState<number>(() => Date.now());
  const prevAuctionHighRef = useRef<{ key: string; num: number; suit: string; player: number } | null>(null);

  // Enforce 1-second cooldown after any other player's declaration to prevent simultaneous shifted bids
  useEffect(() => {
    if (viewState.phase !== 'auction' || !viewState.auction) {
      prevAuctionHighRef.current = null;
      setBidLockUntilMs(0);
      return;
    }
    const dealKey = `${viewState.round}:${viewState.dealSeq}:${viewState.playoff ? 1 : 0}`;
    const h = viewState.auction.high;
    const prev = prevAuctionHighRef.current;
    const serverLockMs = Number(viewState.auction.bidLockMs) || 0;
    const serverLastSeat = typeof viewState.auction.lastBidSeat === 'number' ? viewState.auction.lastBidSeat : h.player;
    const now = Date.now();

    if (serverLockMs > 0 && serverLastSeat >= 0 && serverLastSeat !== mySeat) {
      const target = now + Math.min(AUCTION_BID_COOLDOWN_MS, serverLockMs);
      setBidLockNow(now);
      setBidLockUntilMs(cur => Math.max(cur, target));
    } else if (
      prev &&
      prev.key === dealKey &&
      (h.num !== prev.num || h.suit !== prev.suit || h.player !== prev.player) &&
      h.num >= 13 &&
      h.player >= 0 &&
      h.player !== mySeat
    ) {
      setBidLockNow(now);
      setBidLockUntilMs(cur => Math.max(cur, now + AUCTION_BID_COOLDOWN_MS));
    }

    prevAuctionHighRef.current = { key: dealKey, num: h.num, suit: h.suit, player: h.player };
  }, [
    viewState.phase,
    viewState.round,
    viewState.dealSeq,
    viewState.playoff,
    viewState.auction?.high?.num,
    viewState.auction?.high?.suit,
    viewState.auction?.high?.player,
    viewState.auction?.version,
    viewState.auction?.bidLockMs,
    viewState.auction?.lastBidSeat,
    viewState.bidHistory?.length,
    mySeat,
  ]);

  useEffect(() => {
    if (bidLockUntilMs <= Date.now()) return;
    setBidLockNow(Date.now());
    const iv = setInterval(() => {
      const now = Date.now();
      setBidLockNow(now);
      if (now >= bidLockUntilMs) {
        clearInterval(iv);
      }
    }, 80);
    return () => clearInterval(iv);
  }, [bidLockUntilMs]);

  // Reset auction controls to defaults on every new round/redraw/auction entry,
  // reset deputy call card to Mighty (♠A) on every round/call entry,
  // and keep bid stepper above current highest bid mid-auction
  useEffect(() => {
    if (viewState.phase === 'call') {
      setCallSuit(DEFAULT_CALL_CARD.suit);
      setCallRank(DEFAULT_CALL_CARD.rank);
    }
    if (viewState.phase !== 'auction' || !viewState.auction) {
      lastAuctionKeyRef.current = '';
      return;
    }
    const h = viewState.auction.high;
    const minReq = viewState.auction.minBid || 13;
    const auctionKey = `${viewState.round}:${viewState.dealSeq}:${viewState.mult}:${viewState.playoff ? 1 : 0}`;
    if (lastAuctionKeyRef.current !== auctionKey) {
      lastAuctionKeyRef.current = auctionKey;
      const base = getDefaultAuctionBid(minReq);
      const next = getNextAuctionBid(h, minReq, base.num, base.suit);
      setBidNum(next.num);
      setBidSuit(next.suit);
      setCallSuit(DEFAULT_CALL_CARD.suit);
      setCallRank(DEFAULT_CALL_CARD.rank);
      return;
    }
    if (h.num < 13) {
      setBidNum(prev => Math.max(minReq, prev));
      return;
    }
    const next = getNextAuctionBid(h, minReq, bidNum, bidSuit);
    if (next.num !== bidNum || next.suit !== bidSuit) {
      setBidNum(next.num);
      setBidSuit(next.suit);
    }
  }, [
    viewState.phase,
    viewState.round,
    viewState.dealSeq,
    viewState.mult,
    viewState.playoff,
    viewState.auction?.high?.num,
    viewState.auction?.high?.suit,
    viewState.auction?.minBid,
  ]);

  // Clear local selection when phases change
  useEffect(() => {
    setDiscardSet(new Set());
    setSelectedPlayCardId(null);
    if (viewState.phase === 'result') {
      setResultDetailTab('rating');
    } else if (viewState.phase !== 'round-result') {
      setResultDetailOpen(false);
      setResultDetailTab('hands');
    }
  }, [viewState.phase, viewState.round, viewState.trickNo]);

  useEffect(() => {
    if (!resultDetailOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setResultDetailOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resultDetailOpen]);

  const auctionConfirmDealKey = `${viewState.round}:${viewState.dealSeq}:${viewState.playoff ? 1 : 0}`;
  const myLastRoundAuctionBid = useMemo(() => {
    const bids = (viewState.bidHistory || []).filter(
      (b: any) => b.round === viewState.round && Number(b.num) >= 13 && b.seat === mySeat,
    );
    return bids.length > 0 ? bids[bids.length - 1] : null;
  }, [viewState.bidHistory, viewState.round, mySeat]);

  const cancelPendingConfirmBid = useCallback(() => {
    setPendingConfirmBid(null);
  }, []);

  const executeConfirmedPendingBid = useCallback(() => {
    if (confirmSubmitGuardRef.current || !pendingConfirmBid) return;
    const stillValid = canConfirmPendingDeclaration(pendingConfirmBid, {
      phase: viewState.phase,
      dealKey: auctionConfirmDealKey,
      auction: viewState.auction,
      mySeat,
      myLastRoundBid: myLastRoundAuctionBid,
    });
    if (!stillValid) {
      setPendingConfirmBid(null);
      return;
    }
    if (Date.now() < bidLockUntilMs) return;
    const target = pendingConfirmBid;
    confirmSubmitGuardRef.current = true;
    setPendingConfirmBid(null);
    sendAction({ type: 'bid', num: target.num, suit: target.suit, solo: false });
  }, [
    pendingConfirmBid,
    viewState.phase,
    viewState.auction,
    auctionConfirmDealKey,
    mySeat,
    myLastRoundAuctionBid,
    bidLockUntilMs,
  ]);

  // Auto-close confirmation dialog if auction ends, supersedes the pending bid, or player approves
  useEffect(() => {
    if (!pendingConfirmBid) {
      confirmSubmitGuardRef.current = false;
      return;
    }
    const stillValid = canConfirmPendingDeclaration(pendingConfirmBid, {
      phase: viewState.phase,
      dealKey: auctionConfirmDealKey,
      auction: viewState.auction,
      mySeat,
      myLastRoundBid: myLastRoundAuctionBid,
    });
    if (!stillValid) {
      setPendingConfirmBid(null);
    }
  }, [
    pendingConfirmBid,
    viewState.phase,
    viewState.auction,
    auctionConfirmDealKey,
    mySeat,
    myLastRoundAuctionBid,
  ]);

  // Manage Escape key and focus entry/restoration for 16+ bid confirmation dialog
  useEffect(() => {
    if (pendingConfirmBid) {
      if (!confirmDialogWasOpenRef.current) {
        confirmDialogWasOpenRef.current = true;
        requestAnimationFrame(() => {
          confirmCancelBtnRef.current?.focus();
        });
      }
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelPendingConfirmBid();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    if (confirmDialogWasOpenRef.current) {
      confirmDialogWasOpenRef.current = false;
      requestAnimationFrame(() => {
        auctionSubmitBtnRef.current?.focus();
      });
    }
  }, [pendingConfirmBid, cancelPendingConfirmBid]);

  // COM Simultaneous Independent Auction Timers (non-sequential, organic timing)
  const latestComStateRef = useRef(comState);
  latestComStateRef.current = comState;
  const [auctionRetryTick, setAuctionRetryTick] = useState(0);
  const botAuctionRef = useRef<{
    version: number;
    round: number;
    scheduledSeats: Set<number>;
    timers: Map<number, ReturnType<typeof setTimeout>>;
  }>({ version: -1, round: -1, scheduledSeats: new Set(), timers: new Map() });

  useEffect(() => {
    const ref = botAuctionRef.current;
    const clearAll = () => {
      for (const timer of ref.timers.values()) clearTimeout(timer);
      ref.timers.clear();
      ref.scheduledSeats.clear();
    };

    if (mode !== 'com' || comState.phase !== 'auction' || !comState.auction) {
      clearAll();
      ref.version = -1;
      ref.round = -1;
      return;
    }

    const a = comState.auction;
    if (ref.version !== a.version || ref.round !== comState.round) {
      clearAll();
      ref.version = a.version;
      ref.round = comState.round;
    }

    const roundRealBids = comState.bidHistory.filter(b => b.round === comState.round && b.num >= 13);
    const lastRoundBid = roundRealBids.length > 0 ? roundRealBids[roundRealBids.length - 1] : null;
    const activeAppealSeat =
      lastRoundBid &&
      (lastRoundBid.intent === 'ROLE_APPEAL' || lastRoundBid.action === 'ROLE_APPEAL') &&
      comState.players[lastRoundBid.seat]?.bot &&
      !a.approved[lastRoundBid.seat]
        ? lastRoundBid.seat
        : -1;

    const scheduledVersion = a.version;
    for (let seat = 0; seat < 5; seat++) {
      if (!comState.players[seat]?.bot) continue;
      if (!a.active[seat] || a.approved[seat]) continue;
      if (a.requiredBidSeat !== null && a.requiredBidSeat !== seat) continue;
      if (ref.scheduledSeats.has(seat)) continue;

      ref.scheduledSeats.add(seat);
      const role = determineRole(comState.players[seat].hand, aiWeights, comState.kitty);
      const isSelfAppealContinue = seat === activeAppealSeat;
      // Organic non-clockwise delay (+2s human grace window so player can stand first), respecting 1s rival bid lock
      const baseDelayMs = isSelfAppealContinue
        ? (fastMode ? 360 : 750)
        : computeComAuctionDelayMs(role.role, fastMode, Math.random());
      const lockRemMs =
        a.bidLockUntil && a.lastBidSeat !== undefined && a.lastBidSeat !== seat
          ? Math.max(0, a.bidLockUntil - Date.now() + 80)
          : 0;
      const appealYieldMs =
        !isSelfAppealContinue && activeAppealSeat >= 0
          ? Math.max(lockRemMs, fastMode ? 480 : 950)
          : lockRemMs;
      const delayMs = Math.max(baseDelayMs, appealYieldMs);

      const timer = setTimeout(() => {
        ref.timers.delete(seat);
        ref.scheduledSeats.delete(seat);
        const cur = latestComStateRef.current;
        if (cur.phase !== 'auction' || !cur.auction) return;
        const curA = cur.auction;
        if (curA.version !== scheduledVersion) return;
        if (!cur.players[seat]?.bot || !curA.active[seat] || curA.approved[seat]) return;
        if (curA.requiredBidSeat !== null && curA.requiredBidSeat !== seat) return;
        const nowCheck = Date.now();
        if (isAuctionBidLocked(curA, seat, nowCheck)) {
          setAuctionRetryTick(t => t + 1);
          return;
        }
        setComState(prev => {
          if (prev.phase !== 'auction' || !prev.auction) return prev;
          const pa = prev.auction;
          if (pa.version !== scheduledVersion) return prev;
          if (!prev.players[seat]?.bot || !pa.active[seat] || pa.approved[seat]) return prev;
          if (pa.requiredBidSeat !== null && pa.requiredBidSeat !== seat) return prev;
          const now = Date.now();
          if (isAuctionBidLocked(pa, seat, now)) return prev;

          const hand = prev.players[seat].hand;
          const curRole = determineRole(hand, aiWeights, prev.kitty);
          const receivedSignals = extractReceivedSignals(prev.bidHistory, seat, prev.round, aiWeights);
          const dec = decideNextBid(hand, pa.high, curRole, aiWeights, receivedSignals, {
            bidHistory: prev.bidHistory,
            mySeat: seat,
            openKitty: prev.kitty,
            matchScores: prev.matchScores,
            round: prev.round,
            minBid: pa.minBid,
            mult: prev.mult,
            matchRatingRounds: prev.matchRatingRounds || [],
          });
          const myRoundBids = prev.bidHistory.filter(b => b.round === prev.round && b.seat === seat && b.num >= 13);
          const lastMyBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
          if (dec.type === 'BID' && classifyAuctionBid(pa, seat, dec.num, dec.suit as BidSuit, lastMyBid) !== 'invalid') {
            return applyAuctionAction(prev, seat, { type: 'bid', num: dec.num, suit: dec.suit as BidSuit, intent: dec.intent }, now);
          }
          if (pa.requiredBidSeat === seat && pa.high.num < 13) {
            return applyAuctionAction(prev, seat, { type: 'bid', num: pa.minBid, suit: strongestSuit(hand) as BidSuit, intent: 'forced-stand' }, now);
          }
          return applyAuctionAction(prev, seat, { type: 'approve' }, now);
        });
      }, delayMs);

      ref.timers.set(seat, timer);
    }
  }, [mode, comState.phase, comState.round, comState.dealSeq, comState.auction?.version, comState.auction?.requiredBidSeat, comState.auction?.bidLockUntil, fastMode, aiWeights, auctionRetryTick]);

  useEffect(() => {
    return () => {
      for (const timer of botAuctionRef.current.timers.values()) clearTimeout(timer);
      botAuctionRef.current.timers.clear();
    };
  }, []);

  // Persistent Multi-Core Web Worker Pool (up to 6 parallel workers) for off-main-thread parallel PIMC & 5-Trick Alpha-Beta COM thinking
  const aiWorkerPoolRef = useRef<Worker[]>([]);
  const aiReqSeqRef = useRef<number>(0);
  const [thinkingSeat, setThinkingSeat] = useState<number | null>(null);

  useEffect(() => {
    if (mode !== 'com') {
      setThinkingSeat(null);
      for (const w of aiWorkerPoolRef.current) {
        try { w.terminate(); } catch {}
      }
      aiWorkerPoolRef.current = [];
      return;
    }
    return () => {
      for (const w of aiWorkerPoolRef.current) {
        try { w.terminate(); } catch {}
      }
      aiWorkerPoolRef.current = [];
    };
  }, [mode]);

  // COM Automated AI Loop (Turn-based phases: appeal, discard, call, play, trick-end)
  useEffect(() => {
    if (mode !== 'com') return;

    const thinkDelay = fastMode ? 160 : 480;
    const trickEndDelay = fastMode ? 320 : 950;

    if (comState.phase === 'trick-end') {
      const t = setTimeout(() => {
        setComState(prev => advanceAfterTrick(prev));
      }, trickEndDelay);
      return () => clearTimeout(t);
    }

    const active = comState.activeSeat;
    const isBotTurn = active >= 0 && comState.players[active]?.bot;

    if (comState.phase === 'appeal-offer' && isBotTurn) {
      const t = setTimeout(() => {
        setComState(prev => answerAppeal(prev, prev.activeSeat, 'ask'));
      }, thinkDelay);
      return () => clearTimeout(t);
    }
    if (comState.phase === 'appeal-response' && isBotTurn) {
      const t = setTimeout(() => {
        setComState(prev => answerAppeal(prev, prev.activeSeat, 'declare'));
      }, thinkDelay);
      return () => clearTimeout(t);
    }

    if (comState.phase === 'discard' && comState.contract && isBotTurn) {
      const t = setTimeout(() => {
        setComState(prev => {
          if (prev.phase !== 'discard' || !prev.contract) return prev;
          const seat = prev.activeSeat;
          const receivedSignals = extractReceivedSignals(prev.bidHistory || [], seat, prev.round, aiWeights);
          const drop = chooseDiscard(prev.players[seat].hand, prev.contract.suit, {
            num: prev.contract.num,
            params: aiWeights,
            receivedSignals,
            seat,
            bidHistory: prev.bidHistory,
            rolloutBudgetMs: fastMode ? 220 : 600,
          });
          return applyDiscard(prev, seat, drop.map(c => c.id));
        });
      }, thinkDelay);
      return () => clearTimeout(t);
    }

    if (comState.phase === 'call' && comState.contract && isBotTurn) {
      const t = setTimeout(() => {
        setComState(prev => {
          if (prev.phase !== 'call' || !prev.contract) return prev;
          const seat = prev.activeSeat;
          const hand = prev.players[seat].hand;
          const forceSolo = isSoloForced(prev) || prev.contract.solo;
          const receivedSignals = extractReceivedSignals(prev.bidHistory || [], seat, prev.round, aiWeights);
          const chosenCall = chooseNapoleonCall(
            hand,
            prev.discardedKitty,
            prev.contract.suit,
            prev.contract.num,
            aiWeights,
            receivedSignals,
            {
              seat,
              bidHistory: prev.bidHistory,
              rolloutBudgetMs: fastMode ? 220 : 600,
              forceSolo,
              round: prev.round,
              mult: prev.mult,
              matchScores: prev.matchScores,
              matchRatingRounds: prev.matchRatingRounds || [],
            },
          );
          return applyDeputyCall(prev, seat, chosenCall);
        });
      }, thinkDelay);
      return () => clearTimeout(t);
    }

    if (comState.phase === 'play' && comState.contract && isBotTurn) {
      const seat = comState.activeSeat;
      const hand = comState.players[seat]?.hand || [];
      const legal = legalCardsFor(hand, comState.trick, comState.trickNo);
      if (!legal.length) return;

      const c = comState.contract;
      const safePlay = buildBotPlaySafeContract({
        contract: c,
        seat,
        hand,
        round: comState.round,
        mult: comState.mult,
        matchScores: comState.matchScores,
      });

      const currentWinner = comState.trick.length ? winningEntry(safePlay.contract, comState.trickNo, comState.trick) : null;

      const ctx: any = {
        hand,
        legal,
        trick: comState.trick,
        trickNo: comState.trickNo,
        contract: safePlay.contract,
        publicAllLastInfo: safePlay.publicAllLastInfo,
        playedCards: comState.playedCards,
        roundTricks: comState.roundTricks || [],
        voids: comState.voids,
        bidHistory: comState.bidHistory,
        seat,
        deputy: safePlay.knownDeputy,
        openKitty: comState.openKitty || [],
        discardedKitty: seat === c.nap ? comState.discardedKitty : (comState.discardedKitty || []).filter(k => FACE.includes(k.rank)),
        isMySideNap: safePlay.isMySideNap,
        isCurrentNapWinning: currentWinner
          ? (currentWinner.seat === c.nap || (!c.solo && c.revealedCall && currentWinner.seat === c.deputy))
          : false,
        isRevealed: !!c.revealedCall,
        isNapLeading: comState.trick.length > 0 && comState.trick[0].seat === c.nap,
        lastSeat: comState.trick.length === 4,
        params: { ...aiWeights, maxThinkTimeMs: fastMode ? 1400 : 3200 },
        call: c.call,
        points: comState.players.map(p => p.points),
        allianceKittyPoints: comState.allianceKittyPoints,
        currentNapPoints: comState.players[c.nap].points + (c.solo || !c.revealedCall ? 0 : (comState.players[c.deputy]?.points || 0)),
        players: comState.players.map(pl => ({ handCount: pl.hand.length })),
        round: comState.round,
        mult: comState.mult,
        matchScores: comState.matchScores,
      };

      const reqId = ++aiReqSeqRef.current;
      const expectedRound = comState.round;
      const expectedDeal = comState.dealSeq;
      const expectedTrickNo = comState.trickNo;
      const expectedTrickLen = comState.trick.length;
      const minPaceMs = fastMode ? 120 : 380;
      const startedAt = Date.now();
      let cancelled = false;
      let paceTimer: ReturnType<typeof setTimeout> | null = null;
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

      setThinkingSeat(seat);

      const commitCard = (cardId: string) => {
        if (cancelled || aiReqSeqRef.current !== reqId) return;
        const elapsed = Date.now() - startedAt;
        const waitMs = Math.max(0, minPaceMs - elapsed);
        const applyNow = () => {
          if (cancelled || aiReqSeqRef.current !== reqId) return;
          setThinkingSeat(prev => (prev === seat ? null : prev));
          setComState(prev => {
            if (
              prev.phase !== 'play' ||
              !prev.contract ||
              prev.round !== expectedRound ||
              prev.dealSeq !== expectedDeal ||
              prev.trickNo !== expectedTrickNo ||
              prev.trick.length !== expectedTrickLen ||
              prev.activeSeat !== seat ||
              !prev.players[seat]?.bot
            ) {
              return prev;
            }
            const curLegal = legalCardsFor(prev.players[seat].hand, prev.trick, prev.trickNo);
            const validId = curLegal.some(x => x.id === cardId) ? cardId : curLegal[0]?.id;
            return validId ? applyPlayCard(prev, seat, validId) : prev;
          });
        };
        if (waitMs > 0) {
          paceTimer = setTimeout(applyNow, waitMs);
        } else {
          applyNow();
        }
      };

      const runSyncFallback = () => {
        if (cancelled || aiReqSeqRef.current !== reqId) return;
        const chosen = chooseCardWithMCTS(ctx) || chooseCardToPlay(ctx) || legal[0];
        commitCard(chosen.id);
      };

      // Single legal card: no heavy search needed, just smooth natural pacing
      if (legal.length === 1) {
        commitCard(legal[0].id);
        return () => {
          cancelled = true;
          if (paceTimer) clearTimeout(paceTimer);
        };
      }

      // Run 2–6 parallel Web Workers simultaneously (each exploring distinct Bayesian worlds & exact 5-trick Alpha-Beta solves!)
      const desiredWorkers = typeof Worker !== 'undefined'
        ? Math.min(6, Math.max(2, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 4))
        : 0;
      if (desiredWorkers > 0 && aiWorkerPoolRef.current.length < desiredWorkers) {
        while (aiWorkerPoolRef.current.length < desiredWorkers) {
          try {
            aiWorkerPoolRef.current.push(new Worker(new URL('../game/ai-worker.ts', import.meta.url), { type: 'module' }));
          } catch {
            break;
          }
        }
      }

      const pool = aiWorkerPoolRef.current.slice();
      if (pool.length > 0) {
        const shards: PlayShardResult[] = [];
        let settledCount = 0;
        let resolved = false;
        const cleanups: Array<() => void> = [];

        const detachAll = () => {
          for (const fn of cleanups) fn();
          cleanups.length = 0;
          if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
        };

        const finalizeFromShards = () => {
          if (resolved || cancelled) return;
          resolved = true;
          detachAll();
          const merged = mergePlayShardResults(shards, legal);
          if (merged) {
            commitCard(merged.id);
          } else {
            runSyncFallback();
          }
        };

        pool.forEach((worker, wIdx) => {
          const handleMessage = (ev: MessageEvent) => {
            const msg = ev.data;
            if (!msg || msg.requestId !== reqId) return;
            worker.removeEventListener('message', handleMessage);
            worker.removeEventListener('error', handleError);
            settledCount++;
            if (msg.type === 'choose-play-shard-result' && msg.shard) {
              const sh = msg.shard as PlayShardResult;
              shards.push(sh);
              // Instant exit on forced / single-candidate play without waiting for remaining shards
              if (sh.mode === 'forced' && sh.cardId) {
                finalizeFromShards();
                return;
              }
            }
            if (settledCount >= pool.length) {
              finalizeFromShards();
            }
          };
          const handleError = () => {
            worker.removeEventListener('message', handleMessage);
            worker.removeEventListener('error', handleError);
            settledCount++;
            try { worker.terminate(); } catch {}
            aiWorkerPoolRef.current = aiWorkerPoolRef.current.filter(w => w !== worker);
            if (settledCount >= pool.length) {
              finalizeFromShards();
            }
          };
          cleanups.push(() => {
            worker.removeEventListener('message', handleMessage);
            worker.removeEventListener('error', handleError);
          });
          worker.addEventListener('message', handleMessage);
          worker.addEventListener('error', handleError);
          worker.postMessage({
            type: 'choose-play-shard',
            requestId: reqId,
            ctx: { ...ctx, _workerIndex: wIdx },
          });
        });

        // Safety timeout: merge any completed shards immediately (never waste already-computed worlds!)
        fallbackTimer = setTimeout(() => {
          finalizeFromShards();
        }, fastMode ? 2400 : 4800);

        return () => {
          cancelled = true;
          resolved = true;
          detachAll();
          if (paceTimer) clearTimeout(paceTimer);
        };
      }

      // Fallback when Web Worker is unavailable
      fallbackTimer = setTimeout(runSyncFallback, fastMode ? 60 : 120);
      return () => {
        cancelled = true;
        if (paceTimer) clearTimeout(paceTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
      };
    }

    setThinkingSeat(null);
  }, [mode, comState, fastMode, aiWeights]);

  // ============================================================
  // Ranked Turn Timer (10+35s) & Auction No-Bid 流局 Timer (30s)
  // Active ONLY in Ranked online matches (Friend & COM modes have no time limit)
  // ============================================================
  const isTimedOnlineMatch = mode === 'online' && hasMatchTimeLimit(onlineSession?.mode);
  const [turnTimerDisplay, setTurnTimerDisplay] = useState<TurnTimerDisplay | null>(null);
  const [auctionIdleDisplay, setAuctionIdleDisplay] = useState<AuctionIdleDisplay | null>(null);
  const [allLastConfirmSecondsLeft, setAllLastConfirmSecondsLeft] = useState<number | null>(null);

  const isHumanTimedTurn = useMemo(() => {
    if (!isTimedOnlineMatch) return false;
    if (viewState.phase === 'auction') {
      return viewState.activeSeat === mySeat && !!viewState.turnTimer?.startedAt;
    }
    return (
      viewState.activeSeat === mySeat &&
      ['green-prompt', 'appeal-offer', 'appeal-response', 'discard', 'call', 'play'].includes(viewState.phase)
    );
  }, [isTimedOnlineMatch, viewState.phase, viewState.activeSeat, mySeat, viewState.turnTimer?.startedAt]);

  const humanTurnKey = isHumanTimedTurn
    ? `${viewState.round}:${viewState.dealSeq}:${viewState.phase}:${viewState.trickNo}:${viewState.trick.length}:${viewState.activeSeat}`
    : '';

  // Tick Ranked turn timer (Ranked online only)
  useEffect(() => {
    if (!isTimedOnlineMatch || !isHumanTimedTurn) {
      setTurnTimerDisplay(null);
      return;
    }

    const tt = viewState.turnTimer;
    if (!tt || tt.seat !== mySeat || !tt.startedAt) {
      setTurnTimerDisplay(null);
      return;
    }
    const tickOnline = () => {
      const elapsed = Math.max(0, (Date.now() - tt.startedAt) / 1000);
      setTurnTimerDisplay(computeTurnTimerState(elapsed, tt.freeSec, tt.bankSec));
    };
    tickOnline();
    const iv = setInterval(tickOnline, 100);
    return () => clearInterval(iv);
  }, [isHumanTimedTurn, isTimedOnlineMatch, mySeat, viewState.turnTimer]);

  // Auction No-Bid -> 流局 (redeal) Timer (Ranked online only — Friend & COM modes have no time limit)
  const isAuctionWaitingForFirstBid =
    isTimedOnlineMatch &&
    viewState.phase === 'auction' &&
    !!viewState.auction &&
    viewState.auction.high.num < 13;

  useEffect(() => {
    if (!isTimedOnlineMatch || !isAuctionWaitingForFirstBid) {
      setAuctionIdleDisplay(null);
      return;
    }

    const deadline = viewState.auctionIdleDeadline;
    if (!deadline) {
      setAuctionIdleDisplay(null);
      return;
    }
    const tickOnlineIdle = () => {
      const remainingSec = Math.max(0, (deadline - Date.now()) / 1000);
      const elapsed = Math.max(0, AUCTION_IDLE_SECONDS - remainingSec);
      setAuctionIdleDisplay(computeAuctionIdleRemaining(elapsed, AUCTION_IDLE_SECONDS));
    };
    tickOnlineIdle();
    const iv = setInterval(tickOnlineIdle, 100);
    return () => clearInterval(iv);
  }, [isAuctionWaitingForFirstBid, isTimedOnlineMatch, viewState.auctionIdleDeadline]);

  // All-Last Pre-Auction Confirmation Countdown (Ranked 30s only — Friend & COM have no time limit)
  useEffect(() => {
    if (!isTimedOnlineMatch || viewState.phase !== 'all-last-confirm' || !viewState.deadline) {
      setAllLastConfirmSecondsLeft(null);
      return;
    }
    const tickAllLast = () => {
      const remSec = Math.max(0, Math.ceil((viewState.deadline - Date.now()) / 1000));
      setAllLastConfirmSecondsLeft(remSec);
    };
    tickAllLast();
    const iv = setInterval(tickAllLast, 250);
    return () => clearInterval(iv);
  }, [isTimedOnlineMatch, viewState.phase, viewState.deadline]);

  // Pure effect to log state notices and trigger auction bid audio cues without mutating parent inside render/updater
  const lastLoggedNoticeRef = useRef<string>('');
  useEffect(() => {
    if (mode === 'online' && !onlineSession?.state) return;
    const key = `${viewState.round}:${viewState.dealSeq}:${viewState.phase}:${viewState.notice}`;
    if (viewState.notice && key !== lastLoggedNoticeRef.current) {
      lastLoggedNoticeRef.current = key;
      onAddLog(viewState.round, viewState.notice);
      if (viewState.phase === 'auction' && viewState.auction?.high?.num >= 13 && viewState.notice.includes('宣言')) {
        soundFX.playBidChime(viewState.auction.high.num);
      }
    }
  }, [mode, onlineSession?.state, viewState.round, viewState.dealSeq, viewState.phase, viewState.notice, viewState.auction?.high?.num, onAddLog]);

  // Pure state-diff audio engine for card plays, trick-end outcomes, deputy reveal, and online opponent leave/rejoin
  const prevSoundSnapshotRef = useRef<TableSoundSnapshot | null>(null);
  const lastManualPlayRef = useRef<{ cardId: string; at: number } | null>(null);
  const myWasDeputyDealRef = useRef<{ dealKey: string; isDeputy: boolean }>({ dealKey: '', isDeputy: false });
  useEffect(() => {
    if (mode === 'online' && !onlineSession?.state) return;
    const sessionKey = mode === 'online' ? `online:${onlineSession?.matchId || 'none'}` : 'com';
    const dealKey = `${sessionKey}:${viewState.round}:${viewState.dealSeq}`;
    if (myWasDeputyDealRef.current.dealKey !== dealKey) {
      myWasDeputyDealRef.current = { dealKey, isDeputy: false };
    }
    const callId = viewState.contract?.call?.id;
    const myHandIds = viewState.myHand.map(c => c.id);
    if (
      viewState.contract &&
      !viewState.contract.solo &&
      ((callId && myHandIds.includes(callId)) || (viewState.contract.revealedCall && viewState.contract.deputy === mySeat))
    ) {
      myWasDeputyDealRef.current.isDeputy = true;
    }

    const nextSnapshot: TableSoundSnapshot = {
      sessionKey,
      round: viewState.round,
      dealSeq: viewState.dealSeq,
      phase: viewState.phase,
      trickNo: viewState.trickNo,
      trick: viewState.trick,
      lastTrickWinner: viewState.lastTrickWinner,
      contract: viewState.contract
        ? {
            nap: viewState.contract.nap,
            deputy: viewState.contract.deputy,
            solo: Boolean(viewState.contract.solo),
            suit: viewState.contract.suit,
            call: viewState.contract.call,
            revealedCall: Boolean(viewState.contract.revealedCall),
          }
        : null,
      players: viewState.players.map(p => ({
        seat: p.seat,
        disconnected: p.disconnected,
        abandoned: p.abandoned,
      })),
      myHandIds,
    };

    const events = diffTableSoundEvents(prevSoundSnapshotRef.current, nextSnapshot, mySeat, {
      includeLeaveEvents: mode === 'online',
      myWasDeputy: myWasDeputyDealRef.current.isDeputy,
    });
    prevSoundSnapshotRef.current = nextSnapshot;

    for (const ev of events) {
      if (ev.type === 'self-card-play') {
        const recent = lastManualPlayRef.current;
        const alreadySnapped = recent && recent.cardId === ev.card.id && Date.now() - recent.at < 2500;
        if (!alreadySnapped) {
          soundFX.playCardSnap();
        }
      } else if (ev.type === 'opponent-card-play') {
        soundFX.playOpponentCardPlay(ev.options);
      } else if (ev.type === 'deputy-reveal') {
        soundFX.playRevealDeputy();
        if (!isPreviewMode && viewState.contract && !viewState.contract.solo && viewState.contract.revealedCall) {
          const depSeat = viewState.contract.deputy;
          const depPlayer = depSeat >= 0 ? viewState.players[depSeat] : null;
          const depEquippedId =
            depSeat === mySeat
              ? (equippedCosmetics?.deputyRevealId ?? null)
              : (viewState.contract.deputyRevealId ?? null);
          if (depPlayer && !depPlayer.bot && !depPlayer.abandoned && isCosmeticSlotItem(depEquippedId, 'deputy_reveal')) {
            setActiveEffectCutIn({
              kind: 'deputy_reveal',
              key: Date.now() + Math.random(),
              actorName: depPlayer.name,
              callCardId: viewState.contract.call?.id || '',
              equippedItemId: depEquippedId,
            });
          }
        }
      } else if (ev.type === 'trick-end') {
        soundFX.playTrickEnd(ev.outcome, ev.delaySec);
      } else if (ev.type === 'opponent-leave') {
        soundFX.playOpponentLeave(ev.kind);
      } else if (ev.type === 'opponent-rejoin') {
        soundFX.playOpponentRejoin();
      }
    }
  }, [
    mode,
    onlineSession?.state,
    onlineSession?.matchId,
    mySeat,
    viewState.round,
    viewState.dealSeq,
    viewState.phase,
    viewState.trickNo,
    viewState.trick,
    viewState.lastTrickWinner,
    viewState.contract,
    viewState.players,
    viewState.myHand,
    isPreviewMode,
    equippedCosmetics?.deputyRevealId,
  ]);

  // Decoupled visual Role Card Effect detector (uses ONLY public trick & seat info; skips COM & reconnect replays)
  const prevRoleEffectSnapshotRef = useRef<RoleCardTableSnapshot | null>(null);
  const emittedRoleCardKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (isPreviewMode) return;
    if (mode === 'online' && !onlineSession?.state) return;
    const sessionKey = mode === 'online' ? `online:${onlineSession?.matchId || 'none'}` : `com:${comMatchIdRef.current}`;
    const prevSnap = prevRoleEffectSnapshotRef.current;
    if (
      !prevSnap ||
      prevSnap.sessionKey !== sessionKey ||
      prevSnap.round !== viewState.round ||
      prevSnap.dealSeq !== viewState.dealSeq
    ) {
      emittedRoleCardKeysRef.current.clear();
    }

    const nextRoleSnapshot: RoleCardTableSnapshot = {
      sessionKey,
      round: viewState.round,
      dealSeq: viewState.dealSeq,
      phase: viewState.phase,
      trickNo: viewState.trickNo,
      trick: viewState.trick,
      contractSuit: viewState.contract?.suit,
      players: viewState.players.map(p => ({
        seat: p.seat,
        bot: p.bot,
        abandoned: p.abandoned,
        cosmetics: p.cosmetics ? { roleCardEffectId: p.cosmetics.roleCardEffectId } : null,
      })),
      mySeat,
      myEquippedRoleCardId: equippedCosmetics?.roleCardEffectId ?? null,
    };

    const outcome = diffRoleCardEffect(prevSnap, nextRoleSnapshot, emittedRoleCardKeysRef.current);
    prevRoleEffectSnapshotRef.current = nextRoleSnapshot;

    if (outcome.trigger) {
      emittedRoleCardKeysRef.current.add(outcome.trigger.key);
      triggerRoleCardEffect(outcome.trigger);
    } else if (outcome.shouldClear) {
      clearRoleCardEffect();
    }
  }, [
    isPreviewMode,
    mode,
    onlineSession?.state,
    onlineSession?.matchId,
    viewState.round,
    viewState.dealSeq,
    viewState.phase,
    viewState.trickNo,
    viewState.trick,
    viewState.contract?.suit,
    viewState.players,
    mySeat,
    equippedCosmetics?.roleCardEffectId,
    triggerRoleCardEffect,
    clearRoleCardEffect,
  ]);

  // Cosmetic Effect: 17+ Bid Cut-in (only on live new bid for human player; COM skipped; skips initial load/reconnect)
  const prevCutinBidRef = useRef<{ dealKey: string; num: number; suit: string; player: number } | null>(null);
  useEffect(() => {
    if (isPreviewMode) return;
    if (viewState.phase !== 'auction' || !viewState.auction) {
      prevCutinBidRef.current = null;
      return;
    }
    const dealKey = `${mode}:${onlineSession?.matchId || comMatchIdRef.current}:${viewState.round}:${viewState.dealSeq}:${viewState.playoff ? 1 : 0}`;
    const h = viewState.auction.high;
    const prev = prevCutinBidRef.current;
    if (!prev || prev.dealKey !== dealKey) {
      prevCutinBidRef.current = { dealKey, num: h.num, suit: h.suit, player: h.player };
      return;
    }
    if (h.num !== prev.num || h.suit !== prev.suit || h.player !== prev.player) {
      prevCutinBidRef.current = { dealKey, num: h.num, suit: h.suit, player: h.player };
      if (h.num >= 17 && h.player >= 0) {
        const bidder = viewState.players[h.player];
        const bidEquippedId =
          h.player === mySeat
            ? (equippedCosmetics?.bidCutinId ?? null)
            : (bidder?.cosmetics?.bidCutinId ?? null);
        if (bidder && !bidder.bot && !bidder.abandoned && isCosmeticSlotItem(bidEquippedId, 'bid_cutin')) {
          setActiveEffectCutIn({
            kind: 'bid_cutin',
            key: Date.now() + Math.random(),
            actorName: bidder.name,
            bidNum: h.num,
            bidSuit: h.suit,
            solo: Boolean(h.solo),
            equippedItemId: bidEquippedId,
          });
        }
      }
    }
  }, [
    isPreviewMode,
    mode,
    onlineSession?.matchId,
    viewState.phase,
    viewState.round,
    viewState.dealSeq,
    viewState.playoff,
    viewState.auction?.high?.num,
    viewState.auction?.high?.suit,
    viewState.auction?.high?.player,
    viewState.auction?.high?.solo,
    viewState.players,
    mySeat,
    equippedCosmetics?.bidCutinId,
  ]);

  // Cosmetic Effect: 20-Bid Made Victory Motion (once per round, human Napoleon only)
  const lastVictoryMotionKeyRef = useRef<string>('');
  useEffect(() => {
    if (isPreviewMode) return;
    if (viewState.phase !== 'round-result' && viewState.phase !== 'result') {
      setActiveVictoryMotion(null);
      return;
    }
    const r = viewState.result;
    if (!r) return;
    const bidNum = Number(r.bid) || 0;
    const made = Boolean(r.made) && !Boolean(r.allTakeLoss);
    const napSeat = typeof r.nap === 'number' ? r.nap : (viewState.contract?.nap ?? -1);
    const napPlayer = napSeat >= 0 ? viewState.players[napSeat] : null;
    const key = `${mode}:${onlineSession?.matchId || comMatchIdRef.current}:${viewState.round}:${viewState.dealSeq}:${r.round}`;
    const vmEquippedId =
      napSeat === mySeat
        ? (equippedCosmetics?.victoryMotionId ?? null)
        : (napPlayer?.cosmetics?.victoryMotionId ?? null);
    if (
      bidNum === 20 &&
      made &&
      napPlayer &&
      !napPlayer.bot &&
      !napPlayer.abandoned &&
      isCosmeticSlotItem(vmEquippedId, 'victory_motion') &&
      lastVictoryMotionKeyRef.current !== key
    ) {
      lastVictoryMotionKeyRef.current = key;
      setActiveVictoryMotion({
        key: Date.now(),
        winnerName: napPlayer.name,
        suitLabel: `20${r.suit || ''}`,
        solo: Boolean(r.solo),
        equippedVictoryMotionId: vmEquippedId,
      });
    }
  }, [
    isPreviewMode,
    mode,
    onlineSession?.matchId,
    viewState.phase,
    viewState.round,
    viewState.dealSeq,
    viewState.result,
    viewState.contract?.nap,
    viewState.players,
    mySeat,
    equippedCosmetics?.victoryMotionId,
  ]);

  // Track round completions & final match saving (both COM & Online)
  useEffect(() => {
    const r = viewState.result;
    if (!r) return;
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('preview')) {
      return;
    }
    if (viewState.phase === 'round-result' || viewState.phase === 'result') {
      soundFX.playRoundResult(Boolean(r.made));
    }

    const buildRoundEntry = (res: any, seat: number): PastGameRoundRecord => {
      const nap = typeof res.nap === 'number' ? res.nap : (viewState.contract?.nap ?? 0);
      const solo = Boolean(res.solo);
      const deputy = typeof res.deputy === 'number' ? res.deputy : (solo ? nap : (viewState.contract?.deputy ?? nap));
      const made = Boolean(res.made);
      const myRole: RoleKey = nap === seat ? 'napoleon' : (!solo && deputy === seat ? 'deputy' : 'alliance');
      const myWon = myRole === 'alliance' ? !made : made;
      return {
        round: Number(res.round) || viewState.round,
        nap,
        deputy,
        num: Number(res.bid) || 13,
        suit: res.suit,
        solo,
        made,
        points: Number(res.points) || 0,
        myRole,
        myWon,
        myPoints: Array.isArray(res.playerPoints) ? Number(res.playerPoints[seat] ?? 0) : undefined,
        myTricksWon: Array.isArray(res.tricksWonBySeat) ? Number(res.tricksWonBySeat[seat] ?? 0) : undefined,
        totalTricks: typeof res.totalTricks === 'number' ? res.totalTricks : undefined,
        myTricksByWinSuit: Array.isArray(res.tricksByWinSuitBySeat) ? res.tricksByWinSuitBySeat[seat] : undefined,
        myTricksByLeadSuit: Array.isArray(res.tricksByLeadSuitBySeat) ? res.tricksByLeadSuitBySeat[seat] : undefined,
      };
    };

    const upsertRound = (entry: PastGameRoundRecord): PastGameRoundRecord[] => {
      const prev = roundHistoryRef.current;
      const roundKey = buildRoundRecordKey(entry.round, viewState.dealSeq);
      if (roundKeysRef.current.has(roundKey)) return prev;
      roundKeysRef.current.add(roundKey);
      const next = [...prev, entry];
      roundHistoryRef.current = next;
      return next;
    };

    const captureRoundTrophy = (res: any, seat: number, gameMode: 'com' | 'ranked' | 'friend') => {
      const nap = typeof res.nap === 'number' ? res.nap : (viewState.contract?.nap ?? 0);
      const solo = Boolean(res.solo);
      const made = Boolean(res.made);
      const allTakeLoss = Boolean(res.allTakeLoss);
      if (nap !== seat || !made || allTakeLoss) return;
      const dealKey = `${viewState.round}:${viewState.dealSeq}`;
      const fromRoundHands = Array.isArray(res.roundHands) ? res.roundHands[seat]?.cards : null;
      const rawHand = validateHand10CardIds(fromRoundHands)
        ?? (postDiscardMyHandRef.current?.dealKey === dealKey ? postDiscardMyHandRef.current.hand : null);
      if (!rawHand) return;
      const candidate = buildPeakTrophyCandidate({
        isNapoleon: true,
        made,
        allTakeLoss,
        declaration: Number(res.bid) || 13,
        suit: res.suit || '♠',
        solo,
        callCardId: solo ? null : (viewState.contract?.call?.id ?? null),
        hand: rawHand,
        points: Number(res.points) || 0,
        round: Number(res.round) || viewState.round,
        achievedAt: Date.now(),
        mode: gameMode,
      });
      matchPeakTrophyRef.current = updateMatchPeakTrophy(matchPeakTrophyRef.current, candidate);
      if (candidate && isElitePeakTrophy(candidate)) {
        const eliteKey = buildRoundRecordKey(candidate.round, viewState.dealSeq);
        if (!eliteTrophyRoundKeysRef.current.has(eliteKey)) {
          eliteTrophyRoundKeysRef.current.add(eliteKey);
          matchEliteTrophiesRef.current = appendMatchEliteTrophy(matchEliteTrophiesRef.current, candidate);
        }
      }
    };

    if (mode === 'com' && comState.lastResult) {
      const lr = comState.lastResult;
      const entry = buildRoundEntry(lr, 0);
      const allRounds = upsertRound(entry);
      captureRoundTrophy(lr, 0, 'com');
      const learnKey = `${comState.round}-${comState.dealSeq}`;
      if (
        onComRoundLearned &&
        (viewState.phase === 'round-result' || viewState.phase === 'result') &&
        learnedRoundKeyRef.current !== learnKey
      ) {
        learnedRoundKeyRef.current = learnKey;
        const nap = typeof lr.nap === 'number' ? lr.nap : (comState.contract?.nap ?? 0);
        const solo = Boolean(lr.solo);
        const deputy = typeof lr.deputy === 'number' ? lr.deputy : (solo ? nap : (comState.contract?.deputy ?? nap));
        const botBlunders = Array.isArray(lr.blunders)
          ? lr.blunders.filter(ev => Boolean(comState.players[ev.seat]?.bot)).length
          : 0;
        onComRoundLearned({
          suit: lr.suit,
          bid: Number(lr.bid) || 13,
          points: Number(lr.points) || 0,
          made: Boolean(lr.made),
          solo,
          napIsBot: Boolean(comState.players[nap]?.bot),
          deputyIsBot: !solo && Boolean(comState.players[deputy]?.bot),
          blunderCount: botBlunders,
        });
      }
      if (lr.isMatchOver && !recordedMatchRef.current) {
        recordedMatchRef.current = true;
        const myRC = lr.ratingChanges[0];
        onSavePastGame({
          id: `com-${comMatchIdRef.current}`,
          endedAt: Date.now(),
          mode: 'com',
          scores: lr.matchScores,
          playerNames: comState.players.map(p => p.name),
          mySeat: 0,
          myPlacement: myRC.placement,
          ratingDelta: myRC.delta,
          rounds: allRounds,
          ...(typeof myRC.peakDeclaration === 'number' ? { peakDeclaration: myRC.peakDeclaration } : {}),
          ...(typeof myRC.peakDelta === 'number' ? { peakDelta: myRC.peakDelta } : {}),
          ratingFormulaVersion: 2,
          ...(matchPeakTrophyRef.current ? { peakTrophy: matchPeakTrophyRef.current } : {}),
          ...(matchEliteTrophiesRef.current.length > 0 ? { eliteTrophies: matchEliteTrophiesRef.current } : {}),
        });
      }
    } else if (mode === 'online' && onlineSession && (viewState.phase === 'round-result' || viewState.phase === 'result')) {
      const entry = buildRoundEntry(r, mySeat);
      const localRounds = upsertRound(entry);
      captureRoundTrophy(r, mySeat, onlineSession.mode);
      if (viewState.phase === 'result' && !recordedMatchRef.current) {
        recordedMatchRef.current = true;
        const myRC = Array.isArray(r.ratingChanges) ? r.ratingChanges[mySeat] : null;
        const placement = myRC?.placement ?? (Array.isArray(r.placements) ? r.placements[mySeat] : 1) ?? 1;
        const delta = myRC?.delta ?? 0;
        const serverRounds: PastGameRoundRecord[] = Array.isArray(r.matchRounds)
          ? r.matchRounds.map((mr: any) => buildRoundEntry(mr, mySeat))
          : [];
        const allRounds = serverRounds.length >= localRounds.length ? serverRounds : localRounds;
        onSavePastGame({
          id: `online-${onlineSession.matchId}`,
          endedAt: Date.now(),
          mode: onlineSession.mode,
          scores: Array.isArray(r.matchScores) ? r.matchScores : viewState.players.map(p => p.score),
          playerNames: viewState.players.map(p => p.name),
          mySeat,
          myPlacement: placement,
          ratingDelta: delta,
          rounds: allRounds,
          ...(typeof myRC?.peakDeclaration === 'number' ? { peakDeclaration: myRC.peakDeclaration } : {}),
          ...(typeof myRC?.peakDelta === 'number' ? { peakDelta: myRC.peakDelta } : {}),
          ratingFormulaVersion: 2,
          ...(matchPeakTrophyRef.current ? { peakTrophy: matchPeakTrophyRef.current } : {}),
          ...(matchEliteTrophiesRef.current.length > 0 ? { eliteTrophies: matchEliteTrophiesRef.current } : {}),
        });
      }
    }
  }, [viewState.phase, viewState.result, viewState.dealSeq]);

  // Synchronous COM match persistence on every state commit (excluding ?preview= URLs)
  useEffect(() => {
    if (mode !== 'com' || isPreviewMode || comSaveConflict) return;
    if (comState.phase === 'result') {
      clearComMatchSave(comMatchIdRef.current);
      onComSaveChange?.();
      return;
    }
    if (lastPersistedComStateRef.current === comState) {
      return;
    }
    lastPersistedComStateRef.current = comState;
    const expectedPrev = comRevisionRef.current > 0 ? comRevisionRef.current : null;
    const nextRevision = comRevisionRef.current + 1;
    const now = Date.now();
    const res = saveComMatchSave(
      {
        schemaVersion: 1,
        comMatchId: comMatchIdRef.current,
        revision: nextRevision,
        savedAt: comSavedAtRef.current,
        updatedAt: now,
        matchState: comState,
        roundHistory: roundHistoryRef.current,
        roundKeys: Array.from(roundKeysRef.current),
        recordedMatch: recordedMatchRef.current,
        learnedRoundKey: learnedRoundKeyRef.current,
        postDiscardMyHand: postDiscardMyHandRef.current,
        matchPeakTrophy: matchPeakTrophyRef.current ?? null,
        matchEliteTrophies: matchEliteTrophiesRef.current,
        eliteTrophyRoundKeys: Array.from(eliteTrophyRoundKeysRef.current),
      },
      expectedPrev,
      { now },
    );
    if (res.ok) {
      comRevisionRef.current = nextRevision;
      onComSaveChange?.();
    } else if (res.conflict) {
      setComSaveConflict(res.reason);
    }
  }, [mode, isPreviewMode, comState, comSaveConflict, onComSaveChange]);

  // Detect external tab updates to nap_com_match_v1 so multi-tab sessions cannot double-play
  useEffect(() => {
    if (mode !== 'com' || isPreviewMode) return;
    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== COM_MATCH_SAVE_KEY) return;
      const loaded = loadComMatchSave();
      if (loaded.status === 'valid') {
        const p = loaded.payload;
        if (p.comMatchId !== comMatchIdRef.current) {
          setComSaveConflict('別のタブで別のCOM戦が保存されたため、このタブの自動保存を停止しました');
        } else if (p.revision > comRevisionRef.current) {
          setComSaveConflict('別のタブで対局が進められたため、二重操作防止のため自動保存を停止しました');
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [mode, isPreviewMode]);

  // Helper: Send action to COM engine OR Online WebSocket
  const sendAction = (action: any) => {
    if (action.type === 'bid') {
      if (Date.now() < bidLockUntilMs) return;
      if (viewState.phase === 'auction' && viewState.auction?.approved?.[mySeat]) return;
    }
    if (mode === 'online' && onlineSession) {
      if (action.type === 'play') {
        const playedId = extractActionCardId(action.card);
        if (playedId) {
          lastManualPlayRef.current = { cardId: playedId, at: Date.now() };
          soundFX.playCardSnap();
        }
      }
      window.dispatchEvent(new CustomEvent('nap-ws-action', { detail: action }));
      return;
    }

    if (action.type === 'green-redraw') {
      setComState(prev => applyGreenRedraw(prev, action.accept));
    } else if (action.type === 'all-last-confirm') {
      setComState(prev => confirmAllLast(prev, mySeat));
    } else if (action.type === 'appeal-ask') {
      setComState(prev => answerAppeal(prev, mySeat, 'ask'));
    } else if (action.type === 'appeal-skip') {
      setComState(prev => answerAppeal(prev, mySeat, 'skip'));
    } else if (action.type === 'appeal-declare') {
      setComState(prev => answerAppeal(prev, mySeat, 'declare'));
    } else if (action.type === 'appeal-stand') {
      setComState(prev => answerAppeal(prev, mySeat, 'stand'));
    } else if (action.type === 'bid') {
      const now = Date.now();
      if (isAuctionBidLocked(comState.auction, 0, now)) return;
      const isAppeal = classifyAuctionBid(comState.auction, 0, action.num, action.suit) === 'signal';
      soundFX.playBidChime(action.num);
      onAddLog(viewState.round, `あなた: ${action.num}${action.suit} ${isAppeal ? 'アピール宣言' : '宣言'}`);
      setComState(prev => applyAuctionAction(prev, 0, { type: 'bid', num: action.num, suit: action.suit, solo: false }, now));
    } else if (action.type === 'approve') {
      setComState(prev => applyAuctionAction(prev, 0, { type: 'approve' }));
    } else if (action.type === 'resume-auction') {
      setComState(prev => applyAuctionAction(prev, 0, { type: 'resume-auction' }));
    } else if (action.type === 'confirm-auction') {
      setComState(prev => applyAuctionAction(prev, 0, { type: 'confirm-auction' }));
    } else if (action.type === 'reopen-auction') {
      setComState(prev => applyAuctionAction(prev, 0, { type: 'reopen-auction' }));
    } else if (action.type === 'discard') {
      setComState(prev => applyDiscard(prev, 0, action.cards));
    } else if (action.type === 'return-to-discard') {
      setComState(prev => returnToDiscard(prev, 0));
    } else if (action.type === 'return-to-auction') {
      setComState(prev => returnToAuction(prev, 0));
    } else if (action.type === 'call') {
      setComState(prev => applyDeputyCall(prev, 0, { suit: action.suit, rank: action.rank, id: `${action.suit}${action.rank}` }));
    } else if (action.type === 'play') {
      const playedId = extractActionCardId(action.card);
      if (playedId) {
        lastManualPlayRef.current = { cardId: playedId, at: Date.now() };
      }
      soundFX.playCardSnap();
      setComState(prev => applyPlayCard(prev, 0, action.card));
    } else if (action.type === 'declare-win') {
      setComState(prev => declareEarlyWin(prev, 0));
    } else if (action.type === 'next-round') {
      setComState(prev => startNextRound(prev));
    } else if (action.type === 'restart-match') {
      recordedMatchRef.current = false;
      roundHistoryRef.current = [];
      roundKeysRef.current.clear();
      postDiscardMyHandRef.current = null;
      matchPeakTrophyRef.current = undefined;
      matchEliteTrophiesRef.current = [];
      eliteTrophyRoundKeysRef.current.clear();
      if (!isPreviewMode) {
        clearComMatchSave(comMatchIdRef.current);
      }
      comMatchIdRef.current = createComMatchId();
      comRevisionRef.current = 0;
      comSavedAtRef.current = Date.now();
      lastPersistedComStateRef.current = null;
      setComSaveConflict(null);
      setComState(
        createMatchState(
          [profile?.id || 'あなた', 'COM 1', 'COM 2', 'COM 3', 'COM 4'],
          [false, true, true, true, true],
        ),
      );
    }
  };

  // Early Win Eligibility Check for Human Lead (COM, Friend & Ranked)
  const humanCanDeclareWin = useMemo(() => {
    if (mode === 'online') {
      return Boolean(viewState.canDeclareWin);
    }
    if (comState.phase !== 'play' || comState.activeSeat !== 0 || comState.trick.length !== 0 || !comState.contract) {
      return false;
    }
    return canDeclareWin({
      hand: comState.players[0].hand,
      trick: comState.trick,
      trickNo: comState.trickNo,
      contract: comState.contract,
      playedCards: comState.playedCards,
      voids: comState.voids,
      seat: 0,
      round: comState.round,
      mult: comState.mult,
      matchScores: comState.matchScores,
      discardedKitty: comState.discardedKitty,
      players: comState.players.map(p => ({ handCount: p.hand.length })),
      points: comState.players.map(p => p.points),
      allianceKittyPoints: comState.allianceKittyPoints,
    });
  }, [mode, viewState.canDeclareWin, comState]);

  const forceSoloInCall = viewState.soloForced;
  const auctionAllLastSummary = useMemo(() => {
    if (viewState.round < 10) return null;
    if (viewState.allLastConfirm?.summary && viewState.allLastConfirm.summary.mult === viewState.mult) {
      return viewState.allLastConfirm.summary;
    }
    if (viewState.players.length === 5) {
      return computeAllLastSummary(viewState.players.map(p => p.score), viewState.mult);
    }
    return null;
  }, [viewState.round, viewState.allLastConfirm, viewState.players, viewState.mult]);
  const callCandidateId = `${callSuit}${callRank}`;
  const isCallDiscarded = viewState.discardedKitty.some(c => c.id === callCandidateId);
  const isCallOwn = viewState.myHand.some(c => c.id === callCandidateId);
  const canConfirmCall = !isCallDiscarded && (!forceSoloInCall || isCallOwn);

  const napPointRange = useMemo(() => {
    if (!viewState.contract || viewState.players.length < 5) return null;
    return computePublicNapPointRange({
      round: viewState.round,
      mult: viewState.mult,
      matchScores: viewState.players.map(p => p.score),
      contract: viewState.contract,
      phase: viewState.phase,
      playerPoints: viewState.players.map(p => p.points),
      allianceKittyPoints: viewState.allianceKittyPoints,
      voids: viewState.voids,
      playerHandCounts: viewState.players.map(p => p.handCount),
    });
  }, [
    viewState.contract,
    viewState.round,
    viewState.mult,
    viewState.players,
    viewState.phase,
    viewState.allianceKittyPoints,
    viewState.voids,
  ]);

  const isPlayLayout = viewState.phase === 'play' || viewState.phase === 'trick-end';
  const currentTrickWinner = useMemo(() => {
    if (!viewState.contract || viewState.trick.length === 0) return null;
    return winningEntry(viewState.contract, viewState.trickNo, viewState.trick);
  }, [viewState.contract, viewState.trickNo, viewState.trick]);

  const faceTracker = useMemo(
    () =>
      computePublicFaceTracker({
        playedCards: viewState.playedCards,
        trick: viewState.trick,
        revealedKitty: viewState.revealedKitty,
        takenFaceCardsByPlayers: viewState.players.map(p => p.takenFaceCards),
        myHand: viewState.myHand,
      }),
    [viewState.playedCards, viewState.trick, viewState.revealedKitty, viewState.players, viewState.myHand],
  );

  // Turn-start chime & document title cue for online matches
  const lastAlertedTurnKeyRef = useRef<string>('');
  useEffect(() => {
    if (mode !== 'online') return;
    if (isHumanTimedTurn && humanTurnKey) {
      document.title = '【あなたの番】Napoleon';
      if (lastAlertedTurnKeyRef.current !== humanTurnKey) {
        lastAlertedTurnKeyRef.current = humanTurnKey;
        soundFX.playTurnAlert();
      }
    } else {
      document.title = 'Napoleon — 5人制ナポレオン';
    }
    return () => {
      document.title = 'Napoleon — 5人制ナポレオン';
    };
  }, [mode, isHumanTimedTurn, humanTurnKey]);

  // Warn before accidental browser close/navigation during active online match (skip when offline/recovering or intentionally reloading)
  const intentionalReloadRef = useRef(false);
  useEffect(() => {
    if (mode !== 'online' || viewState.phase === 'result' || !effectiveOnline || hadOfflineDisconnect) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (intentionalReloadRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [mode, viewState.phase, effectiveOnline, hadOfflineDisconnect]);

  const handleSafeReload = () => {
    intentionalReloadRef.current = true;
    window.location.reload();
  };

  // Keyboard ergonomics: Escape closes overlays/deselects; Enter confirms selected card or next round
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        if (peakRankingOpen) setPeakRankingOpen(false);
        else if (confirmLeaveOpen) setConfirmLeaveOpen(false);
        else if (trackerOpen) setTrackerOpen(false);
        else if (stampMenuOpen) setStampMenuOpen(false);
        else if (selectedPlayCardId) setSelectedPlayCardId(null);
      } else if (e.key === 'Enter') {
        if (viewState.phase === 'play' && viewState.activeSeat === mySeat && selectedPlayCardId) {
          const cid = selectedPlayCardId;
          setSelectedPlayCardId(null);
          sendAction({ type: 'play', card: cid });
        } else if (
          viewState.phase === 'round-result' &&
          !resultDetailOpen &&
          !peakRankingOpen &&
          !confirmLeaveOpen &&
          !(e.target instanceof HTMLButtonElement)
        ) {
          sendAction({ type: 'next-round' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [peakRankingOpen, confirmLeaveOpen, resultDetailOpen, trackerOpen, stampMenuOpen, selectedPlayCardId, viewState.phase, viewState.activeSeat, mySeat]);

  const comAbandonOutcome = useMemo(
    () => computeComAbandonRatingChange(comState.matchScores, 0),
    [comState.matchScores],
  );

  const handleRequestLeave = () => {
    if ((mode === 'online' || mode === 'com') && viewState.phase !== 'result') {
      setConfirmLeaveOpen(true);
      return;
    }
    if (viewState.phase === 'result') {
      onReturnLobby();
      return;
    }
    onLeave();
  };

  const handleSendStamp = (rawId: string, stamp: BankaraStamp) => {
    if (!effectiveLoadoutIds.includes(rawId)) return;
    const now = Date.now();
    if (now < stampCooldownUntil) return;
    setStampCooldownUntil(now + STAMP_COOLDOWN_MS);
    setStampMenuOpen(false);
    if (mode === 'online') {
      window.dispatchEvent(
        new CustomEvent('nap-ws-stamp-send', {
          detail: { stampId: rawId, text: stamp.text },
        }),
      );
    } else {
      const myName = viewState.players[mySeat]?.name || profile?.id || 'あなた';
      triggerStampDisplay(mySeat, myName, rawId, stamp, now);
    }
  };

  const currentMatchKey =
    mode === 'com'
      ? `com-${comMatchIdRef.current}`
      : onlineSession?.matchId
        ? `online-${onlineSession.matchId}`
        : '';

  return (
    <div className="h-[100dvh] max-w-6xl mx-auto pt-[calc(0.375rem+var(--safe-top))] pb-[max(0.5rem,var(--safe-bottom))] pl-[max(0.5rem,var(--safe-left))] pr-[max(0.5rem,var(--safe-right))] sm:pl-[max(1.5rem,var(--safe-left))] sm:pr-[max(1.5rem,var(--safe-right))] flex flex-col overflow-hidden select-none relative">
      <VictoryMotion payload={activeVictoryMotion} onSkip={skipVictoryMotion} />
      <EffectCutIn payload={activeEffectCutIn} onSkip={skipEffectCutIn} />

      {/* Non-blocking Stamp Cut-In (Image-only with sender name, <= 1.5s) */}
      {activeStampCutIn && (
        <div
          key={`${activeStampCutIn.seat}-${activeStampCutIn.at}`}
          role="status"
          aria-live="polite"
          data-testid="bankara-stamp-cutin"
          className="bankara-cutin-banner fixed left-1/2 top-[calc(3rem+var(--safe-top))] sm:top-[calc(3.5rem+var(--safe-top))] z-50 pointer-events-none flex items-center gap-2.5 px-3 py-1.5 rounded-xl border bg-[#071813]/92 shadow-[0_12px_28px_rgba(0,0,0,0.58)]"
          style={{ borderColor: activeStampCutIn.stamp.accentHex }}
        >
          <StampArtwork stampId={activeStampCutIn.stampId} size="lg" />
          <div className="text-[11px] font-bold text-[#dce7e1] leading-tight pr-1 max-w-[110px] truncate">
            {activeStampCutIn.name}
          </div>
        </div>
      )}

      {/* Immediate Offline Alert Overlay on GameTable when navigator.onLine === false (and refresh prompt after recovery) */}
      {(!effectiveOnline || hadOfflineDisconnect) && (
        <div
          role="alert"
          data-testid="offline-alert"
          className={`fixed left-[calc(0.75rem+var(--safe-left))] right-[calc(0.75rem+var(--safe-right))] sm:left-1/2 sm:right-auto sm:-translate-x-1/2 top-[calc(3.5rem+var(--safe-top))] z-[60] sm:w-[min(560px,94vw)] p-4 rounded-xl border text-white shadow-2xl ${
            !effectiveOnline
              ? 'border-[#ff8b7b]/80 bg-[#321411]/98'
              : 'border-[#e1bc70]/75 bg-[#122e24]/98'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <WifiOff className={`w-5 h-5 shrink-0 mt-0.5 ${!effectiveOnline ? 'text-[#ff9e82]' : 'text-[#f4d78e]'}`} />
              <div>
                <div className="text-sm font-bold text-white">
                  {!effectiveOnline ? 'オフラインです' : '通信が復帰しました（リフレッシュ推奨）'}
                </div>
                <p className={`text-xs mt-0.5 leading-relaxed ${!effectiveOnline ? 'text-[#ffd6cd]' : 'text-[#cde0d5]'}`}>
                  {!effectiveOnline
                    ? 'ネットワーク接続が切断されました。対局を続けるには通信回復後にページのリフレッシュ（再読み込み）が必要です。'
                    : 'オフライン切断を検知しました。最新の卓状態へ確実に同期するためページを再読み込みしてください。'}
                  {mode === 'online' && '再読み込み後、進行中の対局へ自動で復帰できます。'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSafeReload}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                ページを再読み込み
              </button>
              {effectiveOnline && (
                <button
                  type="button"
                  aria-label="通知を閉じる"
                  onClick={() => setHadOfflineDisconnect(false)}
                  className="min-h-[44px] min-w-[40px] flex items-center justify-center rounded-lg border border-white/20 text-[#cbd8d1] hover:text-white hover:bg-white/10"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking WebSocket Reconnecting Notice (when online but WS momentarily dropped) */}
      {effectiveOnline && mode === 'online' && !wsConnected && (
        <div
          role="status"
          data-testid="ws-reconnecting-banner"
          className="shrink-0 mb-1 px-3 py-1.5 rounded-lg border border-[#e1bc70]/50 bg-[#2a2110] flex items-center justify-between gap-2 text-xs text-[#f4d78e]"
        >
          <span>サーバーと再接続中です…復帰しない場合はページを再読み込みしてください。</span>
          <button
            type="button"
            onClick={handleSafeReload}
            className="px-2.5 py-1 rounded bg-[#e1bc70] text-[#0c2019] font-bold text-[11px] whitespace-nowrap shrink-0"
          >
            再読み込み
          </button>
        </div>
      )}

      {/* Multi-Tab COM Save Conflict Warning */}
      {mode === 'com' && comSaveConflict && (
        <div
          role="alert"
          data-testid="com-save-conflict-banner"
          className="shrink-0 mb-1 px-3 py-1.5 rounded-lg border border-[#ff8b7b]/60 bg-[#361714] flex items-center justify-between gap-2 text-xs text-[#ffd2c8]"
        >
          <span>{comSaveConflict}</span>
          <button
            type="button"
            onClick={handleSafeReload}
            className="px-2.5 py-1 rounded bg-[#e1bc70] text-[#0c2019] font-bold text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
          >
            最新状態を読み込む
          </button>
        </div>
      )}

      {/* Compact Top Bar — Unboxed Typographic Metadata */}
      <header className="min-h-[44px] shrink-0 flex items-center justify-between gap-1 border-b border-white/10">
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0 overflow-hidden">
          <button
            type="button"
            onClick={handleRequestLeave}
            className="min-h-[40px] flex items-center gap-1 pr-1 text-xs font-medium text-[#cbd8d1] hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">メニュー</span>
          </button>
          <div className="text-xs text-[#9cb0a5] flex items-center gap-1.5 sm:gap-2 min-w-0 overflow-hidden">
            <span className="font-mono-num font-bold text-white shrink-0">
              {viewState.playoff || endedWithPlayoff
                ? `第10局（PO${viewState.playoffCount > 1 ? viewState.playoffCount : ''}）`
                : `第${viewState.round}局${viewState.round >= 10 ? '（AL）' : ''}`}
            </span>
            {viewState.mult > 1 && (
              <>
                <span className="text-[#567164] shrink-0">·</span>
                <span
                  data-testid="table-header-mult"
                  title={viewState.round < 10 ? '絵札なし（オールグリーン）による倍率' : 'オールグリーン再配り倍率'}
                  className="font-mono-num text-[11px] sm:text-xs text-[#f4d78e] font-extrabold shrink-0 whitespace-nowrap"
                >
                  {viewState.round < 10 ? `オールグリーン${viewState.mult}倍` : `${viewState.mult}倍`}
                </span>
              </>
            )}
            <span className="hidden sm:inline text-[#567164] shrink-0">·</span>
            <span className="hidden sm:inline truncate min-w-0">
              {mode === 'online' ? (onlineSession?.mode === 'ranked' ? 'レート戦' : '友人戦') : 'COM戦'}
            </span>
            <span className="hidden sm:inline text-[#567164] shrink-0">·</span>
            <span data-testid="table-header-rating" className="hidden sm:inline font-mono-num text-[#e1bc70] shrink-0">
              {mode === 'com' ? `COM RATE ${effectiveComRating}` : `RATE ${profile?.rating ?? 1000}`}
            </span>
            <span className="hidden md:inline text-[#567164] shrink-0">·</span>
            <span data-testid="table-header-peak" className="hidden md:inline font-mono-num text-[#cbd8d1] shrink-0">
              最高成功宣言 <strong className="text-[#f4d78e]">{myCurrentPeak?.peakValue ?? 12}</strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-0.5 sm:gap-2.5 shrink-0">
          {mode === 'com' && (
            <button
              type="button"
              onClick={() => setFastMode(f => !f)}
              title={fastMode ? '思考速度: 高速（クリックで通常）' : '思考速度: 通常（クリックで高速）'}
              aria-label={fastMode ? '思考速度: 高速' : '思考速度: 通常'}
              className={`min-h-[36px] min-w-[28px] sm:min-w-0 flex items-center justify-center gap-1 px-1 sm:px-2 py-1 rounded text-[11px] font-semibold transition-colors whitespace-nowrap ${
                fastMode ? 'bg-[#e1bc70]/20 text-[#f4d78e]' : 'text-[#b5c7bd] hover:text-white'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{fastMode ? '高速' : '通常'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setTrackerOpen(o => !o)}
            aria-label="残札確認"
            aria-expanded={trackerOpen}
            className={`min-h-[36px] flex items-center justify-center gap-1 px-1.5 sm:px-2 rounded text-xs transition-colors whitespace-nowrap ${
              trackerOpen ? 'bg-[#e1bc70]/20 text-[#f4d78e]' : 'text-[#cbd8d1] hover:text-white'
            }`}
          >
            <Layers className="w-4 h-4 text-[#e1bc70]" />
            <span className="hidden sm:inline">残札</span>
            <span className="font-mono-num text-[11px] text-[#f4d78e]">{faceTracker.unseenCount}</span>
          </button>
          <button
            type="button"
            data-testid="open-peak-ranking-btn"
            onClick={() => setPeakRankingOpen(true)}
            aria-label="最高成功宣言ランキング"
            className={`min-h-[36px] min-w-[30px] sm:min-w-[36px] flex items-center justify-center gap-1 px-1 sm:px-1.5 rounded text-xs transition-colors whitespace-nowrap cursor-pointer ${
              peakRankingOpen ? 'bg-[#e1bc70]/20 text-[#f4d78e]' : 'text-[#cbd8d1] hover:text-white'
            }`}
          >
            <Trophy className="w-4 h-4 text-[#e1bc70]" />
            <span className="hidden sm:inline">宣言順位</span>
          </button>
          <button type="button" onClick={onOpenLogs} aria-label="ログ" className="min-h-[36px] min-w-[30px] sm:min-w-[36px] flex items-center justify-center gap-1 px-1 sm:px-1.5 text-xs text-[#cbd8d1] hover:text-white whitespace-nowrap">
            <ScrollText className="w-4 h-4 text-[#e1bc70]" />
            <span className="hidden sm:inline">ログ</span>
          </button>
          <button type="button" onClick={onOpenRules} aria-label="ルール" className="min-h-[36px] min-w-[30px] sm:min-w-[36px] flex items-center justify-center gap-1 px-1 sm:px-1.5 text-xs text-[#cbd8d1] hover:text-white whitespace-nowrap">
            <BookOpen className="w-4 h-4 text-[#e1bc70]" />
            <span className="hidden sm:inline">ルール</span>
          </button>
          <button type="button" onClick={onToggleMute} aria-label={muted ? '音声オン' : '音声オフ'} className="min-h-[36px] min-w-[30px] sm:min-w-[36px] flex items-center justify-center text-[#cbd8d1] hover:text-white">
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#e1bc70]" />}
          </button>
          <span className="text-[11px] sm:text-xs font-bold text-[#f4d78e] whitespace-nowrap pl-0.5">
            {PHASE_LABELS[viewState.phase] || viewState.phase}
          </span>
        </div>
      </header>

      {/* Contract & Live Notice Strip */}
      <div className="shrink-0 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-1.5 px-2 text-xs">
        {viewState.contract ? (() => {
          const declDisplay = formatDeclarationDisplay({
            round: viewState.round,
            mult: viewState.mult,
            matchScores: viewState.players.map(p => p.score),
            contract: viewState.contract,
            phase: viewState.phase,
          });
          return (
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[#dce8e0]">
              <span data-testid="table-contract-declaration">
                宣言{' '}
                <strong className="font-mono-num text-[#f4d78e] text-sm">
                  {declDisplay.primaryNum}{viewState.contract.suit}
                </strong>
                {declDisplay.conditionalSuffix && (
                  <span className="text-[11px] font-medium text-[#f4d78e]/90 whitespace-nowrap">
                    {declDisplay.conditionalSuffix}
                  </span>
                )}
              </span>
              {viewState.contract.call && (
                <span>
                  指名 <strong className="text-white">{viewState.contract.call.id}</strong>
                </span>
              )}
              <span className="font-mono-num" data-testid="table-contract-points">
                ナポレオン側{' '}
                <strong className="text-[#83e3b4]">
                  {napPointRange
                    ? (napPointRange.minNapPts === napPointRange.maxNapPts
                      ? napPointRange.minNapPts
                      : `${napPointRange.minNapPts}〜${napPointRange.maxNapPts}`)
                    : 0}
                </strong>
                /{napPointRange && napPointRange.minTargetNum !== napPointRange.maxTargetNum
                  ? `${napPointRange.minTargetNum}〜${napPointRange.maxTargetNum}`
                  : declDisplay.pointsTargetNum}点
              </span>
              {viewState.revealedKitty.length > 0 && (
                <span className="inline-flex items-center gap-1">
                  <span className="text-[#ff9e82]">捨て札</span>
                  {viewState.revealedKitty.map(fc => {
                    const isRed = fc.suit === '♥' || fc.suit === '♦';
                    return (
                      <span
                        key={fc.id}
                        className={`px-1 py-[1px] rounded-[3px] bg-white/12 font-mono-num text-[10px] font-bold leading-tight ${
                          isRed ? 'text-[#ff948a]' : 'text-[#f2f6f3]'
                        }`}
                      >
                        {fc.suit}{fc.rank}
                      </span>
                    );
                  })}
                </span>
              )}
            </div>
          );
        })() : (
          <div className="text-[#e8d7a9] font-medium text-center">{viewState.notice}</div>
        )}
      </div>

      {/* Felt Card Table Area (>80% unobstructed table space) */}
      <div className="relative flex-1 min-h-0 my-1">
        {/* Emerald Felt Oval */}
        <div
          className="absolute inset-[6%_7%_8%] rounded-[999px] border border-[#d7ebd9]/18 shadow-[inset_0_0_80px_rgba(0,0,0,0.45)]"
          style={{ background: 'radial-gradient(ellipse, #136147 0%, #0b4836 55%, #073227 100%)' }}
        />

        {/* 5 Clockwise Player Seats */}
        {(() => {
          const roundBidsForSeats = (viewState.bidHistory || []).filter(
            (b: any) => b.round === viewState.round && Number(b.num) >= 13,
          );
          const latestBidBySeat: Record<number, { num: number; suit: string; solo?: boolean }> = {};
          for (const b of roundBidsForSeats) {
            latestBidBySeat[b.seat] = { num: b.num, suit: b.suit, solo: b.solo };
          }
          return viewState.players.map((pl, idx) => {
            const relSeat = (idx - mySeat + 5) % 5;
            const isAuctionHigh = viewState.phase === 'auction' && viewState.auction?.high?.player === idx;
            const isActive = (viewState.activeSeat === idx && !['round-result', 'result'].includes(viewState.phase)) || isAuctionHigh;
            const isWinner = viewState.lastTrickWinner === idx;
            const seatWidthClass = relSeat === 0 ? 'w-[min(220px,62vw)] sm:w-[210px]' : 'w-[116px] sm:w-[166px]';
            const seatLastBid = latestBidBySeat[idx];
            return (
              <div
                key={idx}
                className={`absolute ${seatStamps[idx] ? 'z-40' : 'z-10'} ${seatWidthClass} px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg border text-center transition-colors ${getSeatPositionClass(relSeat, isPlayLayout)} ${
                  isAuctionHigh
                    ? 'bg-[#211d0f]/95 border-[#f4d78e] shadow-[0_0_18px_rgba(244,215,142,0.35)]'
                    : isActive
                      ? 'bg-[#071a15]/95 border-[#e1bc70] shadow-[0_0_16px_rgba(225,188,112,0.3)]'
                      : isWinner
                        ? 'bg-[#071a15]/95 border-[#5ede97]'
                        : 'bg-[#071a15]/95 border-white/15'
                }`}
              >
                <div className="flex items-center justify-center gap-1.5 text-[11px] sm:text-xs font-bold truncate">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: SEAT_COLORS[idx] }} />
                  <span className="truncate text-white">{pl.name}</span>
                  {pl.role && (
                    <span className={`shrink-0 text-[9px] sm:text-[10px] font-bold ${pl.role.includes('ナポレオン') ? 'text-[#f4d78e]' : pl.role.includes('副官') ? 'text-[#83e3b4]' : 'text-[#9ab0a4]'}`}>
                      {pl.role === 'ナポレオン' ? 'NAP' : pl.role === '副官(秘密)' ? '副(秘)' : pl.role}
                    </span>
                  )}
                </div>
                {mode === 'online' && (pl.rating !== null || pl.disconnected || pl.abandoned) && (
                  <div className="mt-0.5 flex items-center justify-center gap-1.5 text-[10px] font-mono-num text-[#9ab0a4] leading-none">
                    {pl.rating !== null && !pl.bot && <span>R{pl.rating}</span>}
                    {pl.disconnected && <span className="font-sans font-bold text-[#ff9e82]">切断中</span>}
                    {pl.abandoned && <span className="font-sans text-[#9ab0a4]">COM代行</span>}
                  </div>
                )}
                {seatStamps[idx] && (
                  <div
                    key={`${idx}-${seatStamps[idx].at}`}
                    role="status"
                    data-testid={`seat-stamp-${idx}`}
                    className={`bankara-stamp-seat bankara-stamp-${seatStamps[idx].stamp.effect} absolute -top-16 left-1/2 z-40 pointer-events-none`}
                  >
                    <StampArtwork stampId={seatStamps[idx].stampId} size="lg" />
                  </div>
                )}
                {pl.takenFaceCards.length > 0 && (
                  <div className="mt-1 flex flex-wrap items-center justify-center gap-0.5 sm:gap-1" aria-label={`${pl.name}の獲得絵札`}>
                    {pl.takenFaceCards.map((fc, fi) => {
                      const isRed = fc.suit === '♥' || fc.suit === '♦';
                      return (
                        <span
                          key={`${fc.id}-${fi}`}
                          className={`px-1 py-[1px] rounded-[3px] bg-white/12 font-mono-num text-[9px] sm:text-[10px] font-bold leading-tight whitespace-nowrap ${
                            isRed ? 'text-[#ff948a]' : 'text-[#f2f6f3]'
                          }`}
                        >
                          {fc.suit}{fc.rank}
                        </span>
                      );
                    })}
                  </div>
                )}
                {viewState.phase === 'auction' && viewState.auction && (
                  <div className="mt-1 flex items-center justify-center gap-1 text-[10px] sm:text-[11px] font-bold leading-tight">
                    {isAuctionHigh ? (
                      <span className="inline-flex items-center gap-1">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#e1bc70]/25 border border-[#f4d78e]/70 font-mono-num text-[#ffe39c]">
                          <span>最高</span>
                          <strong className="text-xs sm:text-sm leading-none">
                            {viewState.auction.high.num}{viewState.auction.high.suit}
                          </strong>
                          {viewState.auction.high.solo && <span className="text-[9px]">独</span>}
                        </span>
                        <span className={pl.approved ? 'text-[#8fa59a]' : 'text-[#69b897]'}>
                          {pl.approved ? '承認' : '検討'}
                        </span>
                      </span>
                    ) : seatLastBid ? (
                      <span className="inline-flex items-center gap-1">
                        <span className="px-1 py-[1px] rounded bg-white/10 font-mono-num text-[#e6cf98]">
                          {seatLastBid.num}{seatLastBid.suit}{seatLastBid.solo ? '独' : ''}
                        </span>
                        <span className={pl.approved ? 'text-[#8fa59a]' : 'text-[#69b897]'}>
                          {pl.approved ? '承認' : '検討'}
                        </span>
                      </span>
                    ) : pl.approved ? (
                      <span className="text-[#8fa59a]">承認</span>
                    ) : viewState.auction.activeMask?.[idx] ? (
                      <span className="text-[#69b897]">検討中</span>
                    ) : null}
                  </div>
                )}
                {pl.bot && isActive && ['discard', 'call', 'play'].includes(viewState.phase) && (mode === 'online' || thinkingSeat === idx || viewState.phase !== 'play') && (
                  <div className="mt-1 flex items-center justify-center gap-1 text-[10px] font-semibold text-[#f4d78e] animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#f4d78e]" />
                    <span>思考中...</span>
                  </div>
                )}
              </div>
            );
          });
        })()}

        {/* Centered Non-blocking Role Card Effect (strictly below trick cards z-20, above felt) */}
        {activeRoleCardEffect && (
          <div className="pointer-events-none absolute left-1/2 top-[47%] sm:top-[48%] -translate-x-1/2 -translate-y-1/2 z-[15]">
            <RoleCardEffect
              roleKind={activeRoleCardEffect.roleKind}
              suit={activeRoleCardEffect.suit}
              equippedItemId={activeRoleCardEffect.equippedItemId}
              effectKey={activeRoleCardEffect.key}
            />
          </div>
        )}

        {/* Center Trick Cards — Each card labeled with seat color, player name, lead & current winner state */}
        <div className="absolute inset-0 pointer-events-none z-20">
          {viewState.trick.map((entry, trickIdx) => {
            const rel = (entry.seat - mySeat + 5) % 5;
            const seatColor = SEAT_COLORS[entry.seat] || '#e1bc70';
            const playerName = viewState.players[entry.seat]?.name || `P${entry.seat}`;
            const isLead = trickIdx === 0;
            const isCurrentWin = currentTrickWinner?.seat === entry.seat;
            return (
              <div
                key={`${entry.seat}-${entry.card.id}`}
                className={`absolute card-enter flex flex-col items-center gap-1 ${getTrickCardPositionClass(rel)}`}
              >
                <div
                  className="flex items-center gap-1 px-1.5 py-[2px] rounded bg-[#051611]/95 border text-[10px] font-bold leading-none whitespace-nowrap shadow-md max-w-[92px]"
                  style={{ borderColor: isCurrentWin ? '#f4d78e' : `${seatColor}aa` }}
                >
                  <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: seatColor }} />
                  <span className="truncate text-white">{playerName}</span>
                  {isLead && <span className="text-[9px] text-[#83e3b4] shrink-0">先</span>}
                  {isCurrentWin && viewState.phase === 'trick-end' && (
                    <span className="text-[9px] text-[#f4d78e] shrink-0">勝</span>
                  )}
                </div>
                <div
                  className={`relative rounded-[8px] transition-shadow ${
                    isCurrentWin
                      ? 'ring-2 ring-[#f4d78e] shadow-[0_0_16px_rgba(244,215,142,0.45)]'
                      : 'ring-1'
                  }`}
                  style={!isCurrentWin ? { boxShadow: `0 0 0 1px ${seatColor}88` } : undefined}
                >
                  <PlayingCard card={entry.card} size="sm" />
                </div>
              </div>
            );
          })}
        </div>

        {/* Center Info: Revealed Discarded Face Cards (Play phase before cards hit felt) */}
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none z-10 px-6">
          {viewState.revealedKitty.length > 0 && viewState.trick.length === 0 && (
            <div className="flex flex-col items-center gap-1.5 mb-2">
              <span className="text-[10px] font-bold tracking-widest text-[#ff9e82]">
                捨て札（+{viewState.allianceKittyPoints}点）
              </span>
              <div className="flex gap-2">
                {viewState.revealedKitty.map(c => <PlayingCard key={c.id} card={c} size="xs" />)}
              </div>
            </div>
          )}
          {viewState.contract && viewState.trick.length === 0 && (
            <div className="text-[11px] text-[#b4c8bd] mt-1">{viewState.notice}</div>
          )}
        </div>
        {viewState.phase === 'trick-end' && (
          <div className="absolute top-[15%] sm:top-[11%] left-1/2 -translate-x-1/2 z-30 pointer-events-none px-2.5 py-1 rounded bg-[#061813]/92 border border-[#e1bc70]/40 text-[11px] font-bold text-[#f4d78e] whitespace-nowrap shadow-lg">
            {viewState.notice}
          </div>
        )}

        {/* Contextual Action Panels */}
        {viewState.phase === 'green-prompt' && viewState.activeSeat === mySeat && (
          <div className="absolute z-30 bottom-[14%] left-1/2 -translate-x-1/2 w-[min(400px,92%)] p-4 rounded-xl border border-[#e1bc70]/45 bg-[#091c17] text-center shadow-2xl">
            <h3 className="text-sm font-bold text-[#f4d78e] mb-1">オールグリーン</h3>
            <p className="text-xs text-[#cedbd3] mb-3">絵札なし。配り直しますか？</p>
            <div className="flex gap-2 justify-center">
              <button type="button" onClick={() => sendAction({ type: 'green-redraw', accept: true })} className="min-h-[40px] px-4 py-2 rounded-lg bg-[#e1bc70] text-[#0c2019] font-bold text-xs">
                配り直す（{viewState.mult + 1}倍）
              </button>
              <button type="button" onClick={() => sendAction({ type: 'green-redraw', accept: false })} className="min-h-[40px] px-4 py-2 rounded-lg border border-white/20 text-xs text-white">
                続行
              </button>
            </div>
          </div>
        )}

        {/* All-Last Pre-Auction Confirmation Popup */}
        {viewState.phase === 'all-last-confirm' && viewState.allLastConfirm && (() => {
          const { confirmed, summary } = viewState.allLastConfirm;
          const myConfirmed = !!confirmed[mySeat];
          const confirmedCount = confirmed.filter(Boolean).length;
          const bottomName = viewState.players[summary.bottomSeat]?.name || `P${summary.bottomSeat + 1}`;
          const fourthName = viewState.players[summary.fourthSeat]?.name || `P${summary.fourthSeat + 1}`;
          const thirdName = viewState.players[summary.thirdSeat]?.name || `P${summary.thirdSeat + 1}`;
          const bottomRank = summary.bottomRank ?? 5;
          const fourthRank = summary.fourthRank ?? 4;
          const thirdRank = summary.thirdRank ?? 3;
          const isBottomTied = Boolean(summary.isBottomTied || summary.bottomScore === summary.fourthScore);
          const formatScore = (val: number) => (val > 0 ? `+${val}` : `${val}`);
          return (
            <div
              className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center pt-[calc(0.75rem+var(--safe-top))] pb-[calc(0.75rem+var(--safe-bottom))] pl-[calc(0.75rem+var(--safe-left))] pr-[calc(0.75rem+var(--safe-right))] sm:pt-[calc(1rem+var(--safe-top))] sm:pb-[calc(1rem+var(--safe-bottom))] sm:pl-[calc(1rem+var(--safe-left))] sm:pr-[calc(1rem+var(--safe-right))]"
              role="dialog"
              aria-modal="true"
              aria-labelledby="all-last-confirm-title"
            >
              <div className="game-panel-surface w-full max-w-lg max-h-[min(92dvh,calc(100dvh-var(--safe-top)-var(--safe-bottom)-1.5rem))] flex flex-col rounded-2xl border border-[#e1bc70]/50 text-[#edf3ed] shadow-2xl overflow-hidden">
                <div className="px-4 sm:px-5 py-3.5 border-b border-[#e1bc70]/25 bg-[#071813]/85 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-display text-[10px] tracking-[0.22em] uppercase text-[#e1bc70]/85 leading-none">
                      {viewState.playoff ? 'PLAYOFF BRIEFING' : 'ALL-LAST BRIEFING'}
                    </p>
                    <h2 id="all-last-confirm-title" className="font-display text-lg sm:text-xl font-bold text-white leading-tight mt-0.5">
                      {viewState.playoff ? 'プレーオフ 競り前確認' : 'オーラス 競り前確認'}
                    </h2>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {allLastConfirmSecondsLeft !== null && (
                      <span
                        data-testid="all-last-timer"
                        className={`px-2 py-0.5 rounded border font-mono-num text-[11px] font-bold ${
                          allLastConfirmSecondsLeft <= 10
                            ? 'bg-[#ff8b7b]/20 border-[#ff8b7b]/60 text-[#ffb5a8]'
                            : 'bg-[#0c2d23] border-[#83e3b4]/45 text-[#9ee8c3]'
                        }`}
                      >
                        自動進行 {allLastConfirmSecondsLeft}秒
                      </span>
                    )}
                    {viewState.playoff && (
                      <span className="px-2 py-0.5 rounded bg-[#f59e0b]/20 border border-[#f59e0b]/50 text-[#fcd34d] text-[11px] font-bold">
                        {viewState.playoffCount > 1 ? `延長第${viewState.playoffCount}戦` : '延長戦'}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded bg-[#e1bc70]/15 border border-[#e1bc70]/45 text-[#f4d78e] font-mono-num text-[11px] font-bold">
                      得点×{summary.mult * 2}
                    </span>
                  </div>
                </div>

                <div className="p-4 sm:p-5 overflow-y-auto emerald-scroll space-y-3.5">
                  {/* Current 3rd / 4th / 5th standings context (tied bottom displays both as 4位, never 5位) */}
                  <div className="grid grid-cols-3 gap-2 text-center rounded-xl bg-[#071813]/75 border border-white/10 p-2.5">
                    <div>
                      <div className="text-[10px] text-[#9bb3a7]">
                        {isBottomTied ? `${bottomRank}位タイ（最下位）` : `${bottomRank}位（最下位）`}
                      </div>
                      <div className="text-xs font-bold text-white truncate">{bottomName}</div>
                      <div className="font-mono-num text-xs font-bold text-[#ff9e82]">{formatScore(summary.bottomScore)}</div>
                    </div>
                    <div className="border-x border-white/10 px-1">
                      <div className="text-[10px] text-[#9bb3a7]">
                        {isBottomTied ? `${fourthRank}位タイ（最下位）` : `${fourthRank}位`}
                      </div>
                      <div className="text-xs font-bold text-white truncate">{fourthName}</div>
                      <div className="font-mono-num text-xs font-bold text-[#f4d78e]">{formatScore(summary.fourthScore)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#9bb3a7]">
                        {`${thirdRank}位${summary.thirdScore === summary.fourthScore ? 'タイ' : ''}`}
                      </div>
                      <div className="text-xs font-bold text-white truncate">{thirdName}</div>
                      <div className="font-mono-num text-xs font-bold text-[#83e3b4]">{formatScore(summary.thirdScore)}</div>
                    </div>
                  </div>

                  {/* Minimum declaration numbers: 通常 / 組んだら / 逆組み */}
                  <div>
                    <div className="text-[11px] font-bold text-[#e1bc70] mb-2">
                      オーラス最低宣言枚数
                    </div>
                    <div className="grid grid-cols-3 gap-2 sm:gap-2.5">
                      <div className="rounded-xl border border-[#e1bc70]/35 bg-[#0a231c]/90 px-1.5 py-2 sm:p-3 text-center flex flex-col justify-between">
                        <div>
                          <div className="text-xs sm:text-sm font-extrabold text-white">通常</div>
                          <div className="text-[9px] sm:text-[10px] tracking-tight whitespace-nowrap text-[#9bb3a7] leading-tight mt-0.5">
                            {isBottomTied ? `${bottomRank}位タイ立ち・上位副官` : '5位立ち・他家副官'}
                          </div>
                        </div>
                        <div className="mt-2">
                          {summary.normal.achievable ? (
                            <div className="flex items-baseline justify-center gap-1 flex-wrap">
                              <span className="font-mono-num text-2xl sm:text-3xl font-extrabold text-[#f4d78e] leading-none">
                                {summary.normal.minBid}
                                <span className="text-xs font-bold text-[#cbd8d1] ml-0.5">枚〜</span>
                              </span>
                              {summary.normal.isPlayoff && (
                                <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/25 border border-[#f59e0b]/60 text-[#fcd34d] text-[10px] font-extrabold leading-none">
                                  PO
                                </span>
                              )}
                            </div>
                          ) : (
                            <div>
                              <div className="text-sm font-extrabold text-[#ff9e82]">達成不可</div>
                              <div className="text-[10px] text-[#ffb5a1] mt-0.5">20超え</div>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[#83e3b4]/35 bg-[#0a231c]/90 px-1.5 py-2 sm:p-3 text-center flex flex-col justify-between">
                        <div>
                          <div className="text-xs sm:text-sm font-extrabold text-white">組んだら</div>
                          <div className="text-[9px] sm:text-[10px] tracking-tight whitespace-nowrap text-[#9bb3a7] leading-tight mt-0.5">
                            {isBottomTied ? `${bottomRank}位タイ同士で組む` : '5位立ち・4位副官'}
                          </div>
                        </div>
                        <div className="mt-2">
                          {summary.teamed.achievable ? (
                            <div className="flex items-baseline justify-center gap-1 flex-wrap">
                              <span className="font-mono-num text-2xl sm:text-3xl font-extrabold text-[#83e3b4] leading-none">
                                {summary.teamed.minBid}
                                <span className="text-xs font-bold text-[#cbd8d1] ml-0.5">枚〜</span>
                              </span>
                              {summary.teamed.isPlayoff && (
                                <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/25 border border-[#f59e0b]/60 text-[#fcd34d] text-[10px] font-extrabold leading-none">
                                  PO
                                </span>
                              )}
                            </div>
                          ) : (
                            <div>
                              <div className="text-sm font-extrabold text-[#ff9e82]">4位と組めず</div>
                              <div className="text-[10px] text-[#ffb5a1] mt-0.5">20超え</div>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[#83bdff]/35 bg-[#0a231c]/90 px-1.5 py-2 sm:p-3 text-center flex flex-col justify-between">
                        <div>
                          <div className="text-xs sm:text-sm font-extrabold text-white">逆組み</div>
                          <div className="text-[9px] sm:text-[10px] tracking-tight whitespace-nowrap text-[#9bb3a7] leading-tight mt-0.5">
                            {isBottomTied ? `${fourthRank}位タイ立ち・同点副官` : '4位立ち・5位副官'}
                          </div>
                        </div>
                        <div className="mt-2">
                          {summary.reverse.achievable ? (
                            <div className="flex items-baseline justify-center gap-1 flex-wrap">
                              <span className="font-mono-num text-2xl sm:text-3xl font-extrabold text-[#83bdff] leading-none">
                                {summary.reverse.minBid}
                                <span className="text-xs font-bold text-[#cbd8d1] ml-0.5">枚〜</span>
                              </span>
                              {summary.reverse.isPlayoff && (
                                <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/25 border border-[#f59e0b]/60 text-[#fcd34d] text-[10px] font-extrabold leading-none">
                                  PO
                                </span>
                              )}
                            </div>
                          ) : (
                            <div>
                              <div className="text-sm font-extrabold text-[#ff9e82]">達成不可</div>
                              <div className="text-[10px] text-[#ffb5a1] mt-0.5">20超え</div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    {!summary.normal.achievable && !summary.teamed.achievable && summary.soloMin && (
                      <div className="mt-2 rounded-lg border border-[#ff9e82]/45 bg-[#361611]/85 px-3 py-1.5 text-[11px] text-[#ffd4c7] flex items-center justify-between gap-2">
                        <span className="font-bold">他家と組む条件が20超えのため強制ひとり立ち</span>
                        <span className="font-mono-num font-extrabold text-[#ffe39c] shrink-0">
                          {summary.soloMin.achievable
                            ? `最低 ${summary.soloMin.minBid}枚〜${summary.soloMin.isPlayoff ? ' (PO)' : ''}`
                            : '達成不可'}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Appeal eligibility status */}
                  {summary.canAppeal ? (
                    <div className="rounded-xl border border-[#83e3b4]/35 bg-[#0b291f]/80 px-3.5 py-2.5 text-xs text-[#d6efe2] leading-relaxed">
                      <span className="font-extrabold text-[#83e3b4] mr-1.5">アピール可</span>
                      全員の確認後、5位（{bottomName}）は4位（{fourthName}）にJ・マイティの所持を尋ねられます。
                    </div>
                  ) : (
                    <div className="rounded-xl border border-[#f59e0b]/45 bg-[#2a1d0b]/80 px-3.5 py-2.5 text-xs text-[#fde68a] leading-relaxed">
                      <span className="font-extrabold text-[#fbbf24] mr-1.5">アピール不可</span>
                      {summary.appealDisabledReason || `通常と組んだらの最低宣言枚数が同じ（${summary.normal.minBid}枚${summary.normal.isPlayoff ? ' PO' : ''}）のためアピール不可`}。全員の確認後、そのまま競りを開始します。
                    </div>
                  )}

                  {/* Per-player confirmation badges */}
                  <div className="rounded-xl bg-[#071813]/75 border border-white/10 p-2.5">
                    <div className="flex items-center justify-between text-[11px] text-[#a7bab0] mb-2">
                      <span>全員が確認すると進行します</span>
                      <span className="font-mono-num font-bold text-[#f4d78e]">{confirmedCount} / 5人 確認済</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {viewState.players.map((p, idx) => {
                        const isDone = !!confirmed[idx];
                        const isMe = idx === mySeat;
                        return (
                          <div
                            key={`confirm-seat-${idx}`}
                            className={`rounded-lg px-1.5 py-1.5 text-center border text-[10px] ${
                              isDone
                                ? 'border-[#83e3b4]/45 bg-[#103628]/80 text-[#c9f3de]'
                                : isMe
                                  ? 'border-[#e1bc70]/60 bg-[#251f10]/80 text-[#f4d78e]'
                                  : 'border-white/10 bg-white/5 text-[#9eb2a7]'
                            }`}
                          >
                            <div className="font-bold truncate">{p.name}</div>
                            <div className="mt-0.5 font-mono-num font-bold">
                              {isDone ? '✓ 確認済' : '確認待ち'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="px-4 sm:px-5 py-3.5 border-t border-[#e1bc70]/20 bg-[#071813]/85">
                  <button
                    type="button"
                    disabled={myConfirmed}
                    onClick={() => sendAction({ type: 'all-last-confirm' })}
                    className={`w-full min-h-[44px] rounded-xl font-bold text-sm transition-colors ${
                      myConfirmed
                        ? 'bg-white/10 text-[#9bb3a7] cursor-default'
                        : 'bg-[#e1bc70] hover:bg-[#edd08a] text-[#0c2019] shadow-lg'
                    }`}
                  >
                    {myConfirmed ? `確認済み（他のプレイヤー待ち ${confirmedCount}/5）` : '確認'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Unified Open Kitty + Appeal / Simultaneous Auction Stack (Zero overlap on mobile & desktop) */}
        {(viewState.phase === 'auction' || viewState.phase === 'appeal-offer' || viewState.phase === 'appeal-response') && (
          <div className="absolute z-30 bottom-[13%] sm:bottom-[15%] left-1/2 -translate-x-1/2 w-[min(430px,95%)] flex flex-col items-center gap-2 pointer-events-none">
            {/* Prominent, Unobstructed Open Kitty Tray */}
            {viewState.kitty.length > 0 && (
              <div
                aria-label="オープン札"
                className="pointer-events-auto flex items-center gap-3 px-3.5 py-2 rounded-xl border border-[#e1bc70]/65 bg-[#061813]/96 shadow-[0_8px_24px_rgba(0,0,0,0.48)]"
              >
                <div className="flex flex-col items-start gap-1">
                  <span className="text-[11px] font-extrabold tracking-wider text-[#f4d78e]">オープン</span>
                  <div className="flex items-center gap-1">
                    {viewState.kitty.map(c => {
                      const isRed = c.suit === '♥' || c.suit === '♦';
                      return (
                        <span
                          key={`chip-${c.id}`}
                          className={`px-1.5 py-0.5 rounded bg-white/12 font-mono-num text-xs font-bold leading-none ${
                            isRed ? 'text-[#ff948a]' : 'text-[#f2f6f3]'
                          }`}
                        >
                          {c.suit}{c.rank}
                        </span>
                      );
                    })}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {viewState.kitty.map(c => <PlayingCard key={c.id} card={c} size="md" />)}
                </div>
              </div>
            )}

            {/* Appeal Panel (All-Last) */}
            {(viewState.phase === 'appeal-offer' || viewState.phase === 'appeal-response') && viewState.activeSeat === mySeat && (
              <div className="pointer-events-auto w-full p-3.5 rounded-xl border border-[#e1bc70]/45 bg-[#091c17] text-center shadow-2xl">
                <h3 className="text-sm font-bold text-[#f4d78e] mb-1">オールラスト・アピール</h3>
                <p className="text-xs text-[#cedbd3] mb-3">{viewState.notice}</p>
                {viewState.phase === 'appeal-offer' ? (
                  <div className="flex gap-2 justify-center">
                    <button type="button" onClick={() => sendAction({ type: 'appeal-ask' })} className="min-h-[40px] px-4 py-2 rounded-lg bg-[#e1bc70] text-[#0c2019] font-bold text-xs">
                      4位に所持札を尋ねる
                    </button>
                    <button type="button" onClick={() => sendAction({ type: 'appeal-skip' })} className="min-h-[40px] px-4 py-2 rounded-lg border border-white/20 text-xs text-white">
                      アピールしない
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2 justify-center">
                    <button type="button" onClick={() => sendAction({ type: 'appeal-declare' })} className="min-h-[40px] px-4 py-2 rounded-lg bg-[#e1bc70] text-[#0c2019] font-bold text-xs">
                      J・マイティを申告する
                    </button>
                    <button type="button" onClick={() => sendAction({ type: 'appeal-stand' })} className="min-h-[40px] px-4 py-2 rounded-lg border border-white/20 text-xs text-white">
                      申告せず自ら立つ
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Simultaneous Open Auction Panel (Always interactive for eligible player) */}
            {viewState.phase === 'auction' && viewState.auction && (() => {
              const auc = viewState.auction;
              const isEligible = auc.activeMask?.[mySeat] ?? true;
              const myApproved = !!auc.approved?.[mySeat];
              const amHighest = auc.high.player === mySeat;
              const waitingForcedSeat = auc.requiredBidSeat !== null && auc.requiredBidSeat !== mySeat;
              const isBidCoolingDown = bidLockUntilMs > bidLockNow;
              const roundBids = (viewState.bidHistory || []).filter(
                (b: any) => b.round === viewState.round && Number(b.num) >= 13,
              );
              const myRoundBids = roundBids.filter((b: any) => b.seat === mySeat);
              const myLastRoundBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
              const bidKind = classifyAuctionBid(auc, mySeat, bidNum, bidSuit, myLastRoundBid);
              const isAppealSubBid = bidKind === 'signal';
              const canPlaceBid =
                isEligible &&
                !myApproved &&
                !waitingForcedSeat &&
                !isBidCoolingDown &&
                bidKind !== 'invalid';
              const activeSeatsCount = (auc.activeMask || [true, true, true, true, true]).filter(Boolean).length;
              const approvedCount = [0, 1, 2, 3, 4].filter(
                s => (auc.activeMask?.[s] ?? true) && auc.approved?.[s],
              ).length;
              const othersAllApproved =
                amHighest &&
                [0, 1, 2, 3, 4].every(
                  s => !(auc.activeMask?.[s] ?? true) || s === mySeat || !!auc.approved?.[s],
                );

              return (
                <div className="pointer-events-auto w-full p-2.5 sm:p-3.5 rounded-xl border border-[#e1bc70]/45 bg-[#091c17]/97 text-center shadow-2xl">
                  {/* Current Highest Bid Banner */}
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 mb-2 rounded-lg border border-[#e1bc70]/30 bg-[#0d2720]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-bold text-[#9eb2a7] shrink-0">現在の立ち</span>
                      {auc.high.num >= 13 && auc.high.player >= 0 ? (
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: SEAT_COLORS[auc.high.player] }}
                          />
                          <span className="text-xs font-bold text-white truncate">
                            {viewState.players[auc.high.player]?.name}
                          </span>
                          <strong className="font-mono-num text-sm sm:text-base font-extrabold text-[#ffe39c] shrink-0">
                            {auc.high.num}{auc.high.suit}
                            {auc.high.solo ? ' 独' : ''}
                          </strong>
                        </span>
                      ) : (
                        <span className="text-xs font-semibold text-[#cbd8d1]">まだなし</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 text-[10px] font-bold">
                      {auctionIdleDisplay && auc.high.num < 13 && (
                        <span
                          data-testid="auction-idle-timer"
                          className={`px-1.5 py-0.5 rounded font-mono-num border ${
                            auctionIdleDisplay.secondsLeft <= 5
                              ? 'bg-[#461b17] border-[#ff8b7b]/70 text-[#ffb2a6]'
                              : 'bg-[#1a3329] border-[#e1bc70]/45 text-[#f4d78e]'
                          }`}
                        >
                          {viewState.round >= 10 || auc.requiredBidSeat !== null ? '強制立ちまで' : '流局まで'} {auctionIdleDisplay.secondsLeft}秒
                        </span>
                      )}
                      <span data-testid="auction-approval-count" className="px-1.5 py-0.5 rounded bg-white/8 text-[#b5c7bd] font-mono-num">
                        承認 {approvedCount}/{activeSeatsCount}
                      </span>
                    </div>
                  </div>
                  {auctionIdleDisplay && auc.high.num < 13 && (
                    <div className="h-1 w-full rounded-full bg-white/10 overflow-hidden mb-2">
                      <div
                        className={`h-full transition-[width] duration-100 ease-linear ${
                          auctionIdleDisplay.secondsLeft <= 5 ? 'bg-[#ff7f6e]' : 'bg-[#e1bc70]'
                        }`}
                        style={{ width: `${Math.round(auctionIdleDisplay.barFraction * 100)}%` }}
                      />
                    </div>
                  )}

                  {/* Live All-Last Conditions Strip during Auction */}
                  {auctionAllLastSummary && (() => {
                    const s = auctionAllLastSummary;
                    const fmtScore = (v: number) => (v > 0 ? `+${v}` : `${v}`);
                    const bName = viewState.players[s.bottomSeat]?.name || `P${s.bottomSeat + 1}`;
                    const fName = viewState.players[s.fourthSeat]?.name || `P${s.fourthSeat + 1}`;
                    const fmtCase = (c: { achievable: boolean; minBid: number; isPlayoff?: boolean }) =>
                      c.achievable ? `${c.minBid}枚〜${c.isPlayoff ? '(PO)' : ''}` : '不可';
                    const forcedSoloOnly = !s.normal.achievable && !s.teamed.achievable;
                    return (
                      <div
                        data-testid="auction-all-last-conditions"
                        aria-label="オーラス宣言条件"
                        className="mb-2 px-2 py-1.5 rounded-lg border border-[#e1bc70]/35 bg-[#0c261f] text-left"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] mb-1">
                          <span className="font-bold text-[#e1bc70]">
                            {viewState.playoff ? `プレーオフ条件（×${s.mult * 2}）` : `オーラス条件（×${s.mult * 2}）`}
                          </span>
                          <span className="font-mono-num text-[#b5c7bd] truncate">
                            {s.bottomRank ?? 5}位 {bName}({fmtScore(s.bottomScore)}) / {s.fourthRank ?? 4}位 {fName}({fmtScore(s.fourthScore)})
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1 text-[10px] text-center font-mono-num">
                          <div className="rounded px-1 py-0.5 bg-white/5 border border-white/10">
                            <span className="text-[#9bb3a7] mr-1">通常</span>
                            <strong className={s.normal.achievable ? 'text-[#f4d78e]' : 'text-[#ff9e82]'}>
                              {s.normal.achievable ? fmtCase(s.normal) : '不可'}
                            </strong>
                          </div>
                          <div className="rounded px-1 py-0.5 bg-white/5 border border-white/10">
                            <span className="text-[#9bb3a7] mr-1">組む</span>
                            <strong className={s.teamed.achievable ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                              {fmtCase(s.teamed)}
                            </strong>
                          </div>
                          <div className="rounded px-1 py-0.5 bg-white/5 border border-white/10">
                            <span className="text-[#9bb3a7] mr-1">逆組</span>
                            <strong className={s.reverse.achievable ? 'text-[#83bdff]' : 'text-[#ff9e82]'}>
                              {fmtCase(s.reverse)}
                            </strong>
                          </div>
                        </div>
                        {forcedSoloOnly && s.soloMin && (
                          <div className="mt-1 text-[10px] font-bold text-[#ffb5a1] font-mono-num text-center">
                            ※5位は強制ひとり立ち（{s.soloMin.achievable ? `${s.soloMin.minBid}枚〜${s.soloMin.isPlayoff ? '(PO)' : ''}` : '達成不可'}）
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Full Round Bidding Timeline */}
                  <div
                    aria-label="この局の立ち履歴"
                    className="mb-2 px-2 py-1.5 rounded-lg bg-[#061511] border border-white/10 text-left"
                  >
                    <div className="flex items-center justify-between text-[10px] text-[#8fa59a] mb-1">
                      <span className="font-bold">立ち履歴</span>
                      <span className="font-mono-num">{roundBids.length}件</span>
                    </div>
                    {roundBids.length === 0 ? (
                      <div className="text-[10px] text-[#6d8277] text-center py-0.5">宣言なし</div>
                    ) : (
                      <div className="max-h-[54px] overflow-y-auto emerald-scroll flex flex-wrap items-center gap-1 text-[10px]">
                        {roundBids.map((b: any, i: number) => {
                          const isLatest = i === roundBids.length - 1;
                          const isSignal = Boolean(b.signal || b.action === 'signal');
                          return (
                            <span key={`${b.seat}-${b.num}-${b.suit}-${i}`} className="inline-flex items-center gap-1">
                              {i > 0 && <span className="text-[#5e786c]">→</span>}
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
                                  isSignal
                                    ? 'border-dashed border-[#83e3b4]/50 bg-[#103327]/75 text-[#d9f7e8]'
                                    : isLatest
                                      ? 'border-[#f4d78e]/70 bg-[#e1bc70]/18 text-white'
                                      : 'border-white/10 bg-white/5 text-[#cbd8d1]'
                                }`}
                              >
                                <span className="text-[9px] font-mono-num text-[#8fa59a]">{i + 1}.</span>
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: SEAT_COLORS[b.seat] }}
                                />
                                <span className="font-semibold">{viewState.players[b.seat]?.name}</span>
                                <strong className={`font-mono-num ${isSignal ? 'text-[#9ff0c8]' : isLatest ? 'text-[#ffe39c]' : 'text-[#e1bc70]'}`}>
                                  {b.num}{b.suit}{b.solo ? '独' : ''}
                                </strong>
                                {isSignal && (
                                  <span className="text-[9px] font-bold text-[#83e3b4]">アピール</span>
                                )}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {!isEligible ? (
                    <div className="py-1.5 text-xs text-[#9eb2a7]">この局の競りは観戦中…</div>
                  ) : waitingForcedSeat ? (
                    <div className="py-1.5 text-xs text-[#cedbd3]">
                      {viewState.players[auc.requiredBidSeat!]?.name}の宣言待ち…
                    </div>
                  ) : (
                    <>
                      {viewState.appealInfo && (
                        <div className="text-[11px] text-[#83e3b4] mb-1.5 truncate">{viewState.appealInfo}</div>
                      )}
                      {amHighest && !myApproved && othersAllApproved && (
                        <div className="text-[11px] text-[#f4d78e] mb-1.5">
                          他全員が承認済み · 上げるか「承認」に切り替えて確定
                        </div>
                      )}

                      {myApproved && (
                        <div className="text-[11px] text-[#f4b393] mb-1.5">
                          承認中 · 立つ・宣言するには「検討中」に切り替えてください
                        </div>
                      )}

                      {/* Suit selector */}
                      <div className="flex justify-center gap-1.5 mb-1.5">
                        {(['♣', '♦', '♥', '♠', 'NT'] as BidSuit[]).map(s => (
                          <button
                            key={s}
                            type="button"
                            disabled={myApproved}
                            onClick={() => setBidSuit(s)}
                            className={`min-h-[34px] sm:min-h-[38px] min-w-[44px] px-2.5 py-1 rounded-md border text-xs font-bold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                              bidSuit === s
                                ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]'
                                : 'border-white/15 bg-[#112e26] text-white'
                            }`}
                          >
                            {s}
                          </button>
                        ))}
                      </div>

                      {/* Number stepper */}
                      <div className="flex items-center justify-center gap-3 mb-2">
                        <button
                          type="button"
                          disabled={myApproved}
                          onClick={() => setBidNum(n => Math.max(auc.minBid || 13, n - 1))}
                          className="w-9 h-9 rounded border border-white/15 bg-[#112e26] text-white font-bold text-base cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          -
                        </button>
                        <span
                          className={`font-mono-num text-lg sm:text-xl font-bold w-16 ${
                            myApproved ? 'text-[#f4d78e]/45' : 'text-[#f4d78e]'
                          }`}
                        >
                          {bidNum}{bidSuit}
                        </span>
                        <button
                          type="button"
                          disabled={myApproved}
                          onClick={() => setBidNum(n => Math.min(20, n + 1))}
                          className="w-9 h-9 rounded border border-white/15 bg-[#112e26] text-white font-bold text-base cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          +
                        </button>
                      </div>

                      {!myApproved && isAppealSubBid && (
                        <div className="text-[10px] text-[#83e3b4] mb-1.5">
                          ※現在の立ち（{auc.high.num}{auc.high.suit}）は有効のまま、所持スートをアピールします
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2 justify-center items-center">
                        <button
                          ref={auctionSubmitBtnRef}
                          type="button"
                          data-testid="auction-bid-submit"
                          disabled={!canPlaceBid}
                          onClick={() => {
                            if (shouldRequireDeclarationConfirm(bidNum, bidKind)) {
                              setPendingConfirmBid({
                                num: bidNum,
                                suit: bidSuit,
                                dealKey: auctionConfirmDealKey,
                              });
                              return;
                            }
                            sendAction({ type: 'bid', num: bidNum, suit: bidSuit, solo: false });
                          }}
                          className={`min-h-[40px] sm:min-h-[44px] flex-1 sm:flex-initial px-4 py-2 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed font-bold text-xs whitespace-nowrap cursor-pointer ${
                            !myApproved && isAppealSubBid
                              ? 'bg-[#255946] hover:bg-[#2e6b54] border border-[#83e3b4]/60 text-[#e4fbf0]'
                              : 'bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019]'
                          }`}
                        >
                          {myApproved
                            ? '承認中（検討中で宣言可）'
                            : isBidCoolingDown
                              ? '他家宣言直後（1秒待機）'
                              : isAppealSubBid
                                ? `${bidNum}${bidSuit} を宣言（アピール）`
                                : `${bidNum}${bidSuit} を宣言`}
                        </button>
                        <div
                          role="group"
                          aria-label="競りステータス切替"
                          data-testid="auction-status-toggle"
                          className="inline-flex rounded-lg border border-[#e1bc70]/35 bg-[#061511] p-0.5 gap-0.5 shrink-0"
                        >
                          <button
                            type="button"
                            data-testid="auction-status-thinking"
                            aria-pressed={!myApproved}
                            onClick={() => {
                              if (myApproved) sendAction({ type: 'resume-auction' });
                            }}
                            className={`min-h-[38px] sm:min-h-[42px] px-3 py-1.5 rounded-md text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                              !myApproved
                                ? 'bg-[#1a4738] border border-[#83e3b4]/60 text-[#9ff0c8] shadow-inner'
                                : 'text-[#8ea59a] hover:text-white'
                            }`}
                          >
                            検討中
                          </button>
                          <button
                            type="button"
                            data-testid="auction-status-approve"
                            aria-pressed={myApproved}
                            disabled={auc.requiredBidSeat === mySeat && auc.high.num < 13}
                            onClick={() => {
                              if (!myApproved) sendAction({ type: 'approve' });
                            }}
                            className={`min-h-[38px] sm:min-h-[42px] px-3 py-1.5 rounded-md text-xs font-bold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-40 ${
                              myApproved
                                ? 'bg-[#6b3c2c] border border-[#f4b393]/60 text-[#ffe1d2] shadow-inner'
                                : othersAllApproved
                                  ? 'bg-[#e1bc70]/20 border border-[#f4d78e]/75 text-[#ffe39c] hover:bg-[#e1bc70]/35'
                                  : 'text-[#b5c7bd] hover:text-white'
                            }`}
                          >
                            承認
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* 16+ Auction Declaration Confirmation Dialog */}
        {pendingConfirmBid && (() => {
          const isConfirmCoolingDown = bidLockUntilMs > bidLockNow;
          const canConfirmNow =
            !isConfirmCoolingDown &&
            canConfirmPendingDeclaration(pendingConfirmBid, {
              phase: viewState.phase,
              dealKey: auctionConfirmDealKey,
              auction: viewState.auction,
              mySeat,
              myLastRoundBid: myLastRoundAuctionBid,
            });
          return (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="auction-bid-confirm-title"
              data-testid="auction-bid-confirm-dialog"
              onClick={e => {
                if (e.target === e.currentTarget) cancelPendingConfirmBid();
              }}
              className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-start sm:items-center justify-center pt-[calc(14dvh+var(--safe-top))] sm:pt-[calc(1rem+var(--safe-top))] pb-[calc(1rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))]"
            >
              <div className="w-full max-w-sm rounded-2xl border border-[#e1bc70]/45 bg-[#091c17] text-[#edf3ed] p-5 shadow-2xl text-center">
                <div
                  data-testid="auction-bid-confirm-value"
                  className="font-mono-num text-3xl sm:text-4xl font-extrabold text-[#ffe39c] tracking-tight leading-none whitespace-nowrap"
                >
                  {pendingConfirmBid.num}
                  {pendingConfirmBid.suit}
                </div>
                <h2 id="auction-bid-confirm-title" className="mt-3 text-base sm:text-lg font-bold text-white">
                  {pendingConfirmBid.num}
                  {pendingConfirmBid.suit}で立ちますか？
                </h2>
                <div className="mt-5 grid grid-cols-2 gap-2.5">
                  <button
                    ref={confirmCancelBtnRef}
                    type="button"
                    data-testid="auction-bid-confirm-cancel"
                    onClick={cancelPendingConfirmBid}
                    className="min-h-[44px] px-3 py-2 rounded-xl border border-white/20 bg-[#112e26] hover:bg-[#173c32] text-sm font-bold text-white cursor-pointer"
                  >
                    戻る
                  </button>
                  <button
                    type="button"
                    data-testid="auction-bid-confirm-submit"
                    disabled={!canConfirmNow}
                    onClick={executeConfirmedPendingBid}
                    className={`min-h-[44px] px-2.5 py-2 rounded-xl bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-45 disabled:cursor-not-allowed font-bold text-[#0c2019] cursor-pointer leading-tight ${
                      isConfirmCoolingDown ? 'text-[11px] sm:text-xs' : 'text-sm whitespace-nowrap'
                    }`}
                  >
                    {isConfirmCoolingDown ? '他家宣言直後（1秒待機）' : 'この宣言で立つ'}
                  </button>
                </div>
              </div>
            </div>
          );
        })()}

        {viewState.phase === 'discard' && viewState.activeSeat === mySeat && (
          <div className="absolute z-30 bottom-[10%] sm:bottom-[10%] left-1/2 -translate-x-1/2 w-[min(420px,94%)] p-3 sm:p-3.5 rounded-xl border border-[#e1bc70]/45 bg-[#091c17] text-center shadow-2xl">
            <div className="text-sm font-bold text-white">2枚捨ててください</div>
            {viewState.openKitty.length > 0 && (
              <div className="mt-1 flex items-center justify-center gap-1.5 text-[11px] text-[#cbd8d1]">
                <span className="text-[#f4d78e] font-bold">オープン:</span>
                {viewState.openKitty.map(c => {
                  const isRed = c.suit === '♥' || c.suit === '♦';
                  return (
                    <span
                      key={`open-${c.id}`}
                      className={`px-1.5 py-[1px] rounded bg-white/12 font-mono-num text-[11px] font-bold ${
                        isRed ? 'text-[#ff948a]' : 'text-[#f2f6f3]'
                      }`}
                    >
                      {c.suit}{c.rank}
                    </span>
                  );
                })}
              </div>
            )}
            {discardSet.size > 0 && (
              <div className="mt-2 flex items-center justify-center gap-1.5 flex-wrap">
                {Array.from(discardSet).map(cid => {
                  const isRed = cid.startsWith('♥') || cid.startsWith('♦');
                  return (
                    <button
                      key={`sel-${cid}`}
                      type="button"
                      onClick={() =>
                        setDiscardSet(prev => {
                          const next = new Set(prev);
                          next.delete(cid);
                          return next;
                        })
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#e1bc70]/60 bg-[#143429] font-mono-num text-xs font-bold ${
                        isRed ? 'text-[#ff948a]' : 'text-white'
                      }`}
                    >
                      <span>{cid}</span>
                      <span className="text-[10px] text-[#e1bc70]">×</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2.5">
              <button
                type="button"
                onClick={() => sendAction({ type: 'return-to-auction' })}
                className="min-h-[44px] px-3.5 py-2 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 text-xs font-bold text-[#dce6e0] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>競りに戻る</span>
              </button>
              <span className="font-mono-num text-xs text-[#e1bc70]">{discardSet.size} / 2</span>
              <button
                type="button"
                disabled={discardSet.size !== 2}
                onClick={() => sendAction({ type: 'discard', cards: Array.from(discardSet) })}
                className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-40 text-[#0c2019] font-bold text-xs cursor-pointer"
              >
                捨て札を確定
              </button>
            </div>
          </div>
        )}

        {viewState.phase === 'call' && viewState.activeSeat === mySeat && (
          <div className="absolute z-30 bottom-[10%] sm:bottom-[6%] left-1/2 -translate-x-1/2 w-[min(490px,95%)] max-h-[64dvh] overflow-y-auto emerald-scroll p-3.5 sm:p-4 rounded-xl border border-[#e1bc70]/45 bg-[#091c17] text-center shadow-2xl">
            <div className="text-sm font-bold text-[#f4d78e] mb-1">
              {forceSoloInCall ? 'ひとり立ち：手札から指名' : '副官指名（手札から選ぶとひとり立ち）'}
            </div>
            <div className="flex items-center justify-center gap-4 my-2.5">
              <PlayingCard card={{ suit: callSuit, rank: callRank, id: callCandidateId }} size="sm" />
              <div className="text-left">
                <div className="text-lg font-bold text-white">{callCandidateId}</div>
                <div className={`text-[11px] font-bold ${isCallDiscarded ? 'text-[#ff9e82]' : isCallOwn ? 'text-[#f4d78e]' : 'text-[#83e3b4]'}`}>
                  {isCallDiscarded
                    ? '捨て札は指名不可'
                    : forceSoloInCall && !isCallOwn
                      ? '自分の手札から選択'
                      : isCallOwn
                        ? 'ひとり立ち（自分の手札）'
                        : '副官を指名'}
                </div>
              </div>
            </div>
            <div className="flex justify-center gap-1.5 mb-2.5">
              {SUITS.map(s => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setCallSuit(s)}
                  className={`min-h-[40px] min-w-[44px] px-3 py-1 rounded border text-sm font-bold ${callSuit === s ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]' : 'border-white/15 bg-[#112e26] text-white'}`}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 mb-3">
              {RANKS.map(r => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setCallRank(r)}
                  className={`min-w-[36px] min-h-[36px] sm:min-w-[30px] sm:min-h-[30px] px-2 py-1 rounded border text-xs font-bold ${callRank === r ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]' : 'border-white/15 bg-[#112e26] text-[#dce6e0]'}`}
                >
                  {r}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => sendAction({ type: 'return-to-discard' })}
                className="min-h-[42px] px-3 py-2 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 text-xs font-bold text-[#dce6e0] inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>捨て札に戻る</span>
              </button>
              <button
                type="button"
                onClick={() => sendAction({ type: 'return-to-auction' })}
                className="min-h-[42px] px-3 py-2 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 text-xs font-bold text-[#dce6e0] inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>競りに戻る</span>
              </button>
              <button
                type="button"
                disabled={!canConfirmCall}
                onClick={() => sendAction({ type: 'call', suit: callSuit, rank: callRank })}
                className="min-h-[44px] flex-1 sm:flex-initial px-6 py-2.5 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-40 text-[#0c2019] font-bold text-xs cursor-pointer"
              >
                {isCallOwn ? `${callCandidateId} を指名（ひとり立ち）` : `${callCandidateId} を指名する`}
              </button>
            </div>
          </div>
        )}

        {/* Human Selected Card Play Confirmation / Early Win */}
        {viewState.phase === 'play' && viewState.activeSeat === mySeat && (selectedPlayCardId || humanCanDeclareWin) && (
          <div className="absolute z-30 bottom-[13%] sm:bottom-[8%] left-1/2 -translate-x-1/2 w-[min(360px,92%)] p-3 rounded-xl border border-[#e1bc70]/45 bg-[#091c17] text-center shadow-2xl space-y-2.5">
            {selectedPlayCardId && (
              <div className="flex items-center justify-center gap-2.5">
                <span className="text-xs text-[#dce6e0]">
                  選択: <strong className="text-[#f4d78e] text-sm">{selectedPlayCardId}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const cid = selectedPlayCardId;
                    setSelectedPlayCardId(null);
                    sendAction({ type: 'play', card: cid });
                  }}
                  className="min-h-[44px] px-5 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs"
                >
                  出す
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPlayCardId(null)}
                  className="min-h-[44px] px-3.5 py-2 rounded-lg border border-white/20 text-xs text-white"
                >
                  戻す
                </button>
              </div>
            )}
            {humanCanDeclareWin && (
              <button
                type="button"
                onClick={() => sendAction({ type: 'declare-win' })}
                className="min-h-[44px] w-full py-2.5 rounded-lg bg-[#83e3b4] hover:bg-[#9eecc4] text-[#072017] font-bold text-xs"
              >
                上がり宣言
              </button>
            )}
          </div>
        )}

        {/* Public Face Card Tracker Overlay (残札確認) */}
        {trackerOpen && (
          <div
            role="dialog"
            aria-label="既出・残り絵札一覧"
            className="absolute top-2 right-2 z-40 w-[min(320px,92%)] p-3.5 rounded-xl border border-[#e1bc70]/45 bg-[#091c17]/98 text-[#eef4ee] shadow-2xl"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="text-xs font-bold text-[#f4d78e]">
                絵札カウンター（全20枚）
              </div>
              <button
                type="button"
                aria-label="残札確認を閉じる"
                onClick={() => setTrackerOpen(false)}
                className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded hover:bg-white/10 text-[#b5c7bd] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[#9eb5a9] mb-2.5 font-mono-num">
              <span>未出 <strong className="text-white">{faceTracker.unseenCount}</strong></span>
              <span>·</span>
              <span>手札 <strong className="text-[#f4d78e]">{faceTracker.handCount}</strong></span>
              <span>·</span>
              <span>既出 <strong className="text-[#83e3b4]">{faceTracker.playedCount}</strong></span>
              {faceTracker.kittyCount > 0 && (
                <>
                  <span>·</span>
                  <span>捨札 <strong className="text-[#ff9e82]">{faceTracker.kittyCount}</strong></span>
                </>
              )}
            </div>
            <div className="space-y-1.5">
              {(['♠', '♥', '♦', '♣'] as Suit[]).map(suit => {
                const isRed = suit === '♥' || suit === '♦';
                return (
                  <div key={suit} className="flex items-center gap-1.5">
                    <span className={`w-4 text-center font-bold text-xs ${isRed ? 'text-[#ff8f85]' : 'text-white'}`}>
                      {suit}
                    </span>
                    <div className="grid grid-cols-5 gap-1 flex-1">
                      {faceTracker.bySuit[suit].map(fc => (
                        <span
                          key={fc.id}
                          title={
                            fc.status === 'played'
                              ? '既出'
                              : fc.status === 'kitty'
                                ? '捨て札（公開済）'
                                : fc.status === 'hand'
                                  ? '自分の手札'
                                  : '未出'
                          }
                          className={`py-1 rounded text-center font-mono-num text-[11px] font-bold border ${
                            fc.status === 'played'
                              ? 'border-white/5 bg-white/5 text-[#587064] line-through'
                              : fc.status === 'kitty'
                                ? 'border-[#ff8b7b]/50 bg-[#361714] text-[#ff9e82]'
                                : fc.status === 'hand'
                                  ? 'border-[#e1bc70]/70 bg-[#e1bc70]/20 text-[#ffe196]'
                                  : 'border-white/20 bg-[#113128] text-white'
                          }`}
                        >
                          {fc.rank}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-2.5 text-[10px] text-[#839c8f]">
              公開済みの場札・獲得絵札・自分の手札のみを集計しています
            </div>
          </div>
        )}

        {/* Accidental Leave Confirmation Modal (Online & COM Active Match) */}
        {confirmLeaveOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="途中退出の確認"
            className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
          >
            <div className="w-full max-w-sm max-h-[min(90dvh,100%)] overflow-y-auto emerald-scroll p-5 rounded-xl border border-[#e1bc70]/45 bg-[#0b231c] text-[#eef4ee] shadow-2xl">
              <h3 className="text-base font-bold text-white">
                {mode === 'online' && onlineSession?.mode === 'friend'
                  ? '友人戦から離脱しますか？'
                  : mode === 'com'
                    ? 'COM戦を中断・退出しますか？'
                    : '対局を途中退出しますか？'}
              </h3>
              <p className="text-xs text-[#b5c7bd] mt-2 leading-relaxed">
                {mode === 'com' ? (
                  <>
                    「一時保存してロビーへ戻る」を選ぶと現在の局・手札を保持したまま
                    <span className="font-bold text-[#83e3b4]">ペナルティなし</span>
                    で中断できます（48時間以内に再開必須）。途中退出すると敗北扱いとなり、
                    <span className="font-bold text-[#ffb4a8]">
                      COMレートが {comAbandonOutcome.delta}R 減少
                    </span>
                    します（現在 R{effectiveComRating} → R
                    {Math.max(100, Math.round((effectiveComRating + comAbandonOutcome.delta) * 10) / 10)}）。
                  </>
                ) : onlineSession?.mode === 'friend' ? (
                  <>
                    「一時離脱」を選ぶとCPUは勝手に代打ちせず、
                    <span className="font-bold text-[#83e3b4]">あなたが復帰するまで卓は待機</span>
                    します（ロビーからいつでも復帰可能）。完全に抜けてCOM代行に切り替える場合のみ「COM代行で完全退出」を選んでください。
                  </>
                ) : (
                  <>
                    退出するとあなたの席はCOM代行に切り替わります。
                    {onlineSession?.mode === 'ranked' && 'レート戦の途中退出はペナルティ対象になります。'}
                  </>
                )}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmLeaveOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs cursor-pointer"
                >
                  対局に戻る
                </button>
                {mode === 'com' && onPauseCom && (
                  <button
                    type="button"
                    data-testid="pause-com-save-btn"
                    onClick={() => {
                      setConfirmLeaveOpen(false);
                      onPauseCom();
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-[#83e3b4]/60 bg-[#103628] hover:bg-[#174836] text-[#c9f3de] font-bold text-xs cursor-pointer"
                  >
                    一時保存してロビーへ戻る
                  </button>
                )}
                {mode === 'online' && onlineSession?.mode === 'friend' && onPauseFriend && (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmLeaveOpen(false);
                      onPauseFriend();
                    }}
                    className="min-h-[44px] px-4 py-2 rounded-lg border border-[#83e3b4]/60 bg-[#103628] hover:bg-[#174836] text-[#c9f3de] font-bold text-xs cursor-pointer"
                  >
                    一時離脱（復帰まで待機）
                  </button>
                )}
                <button
                  type="button"
                  data-testid="confirm-abandon-btn"
                  onClick={() => {
                    if (mode === 'com' && !recordedMatchRef.current) {
                      recordedMatchRef.current = true;
                      const abandonPeak = computePeakAxisEvaluation(completedRatingRounds)[0];
                      onSavePastGame({
                        id: `com-abandon-${Date.now()}`,
                        endedAt: Date.now(),
                        mode: 'com',
                        scores: comState.matchScores.slice(),
                        playerNames: comState.players.map(p => p.name),
                        mySeat: 0,
                        myPlacement: comAbandonOutcome.placement,
                        ratingDelta: comAbandonOutcome.delta,
                        rounds: roundHistoryRef.current,
                        ...(typeof abandonPeak?.peakDeclaration === 'number'
                          ? { peakDeclaration: abandonPeak.peakDeclaration }
                          : {}),
                        ...(typeof abandonPeak?.peakDelta === 'number'
                          ? { peakDelta: abandonPeak.peakDelta }
                          : {}),
                        ratingFormulaVersion: 2,
                        ...(matchPeakTrophyRef.current ? { peakTrophy: matchPeakTrophyRef.current } : {}),
                        ...(matchEliteTrophiesRef.current.length > 0 ? { eliteTrophies: matchEliteTrophiesRef.current } : {}),
                      });
                    }
                    if (mode === 'com' && !isPreviewMode) {
                      clearComMatchSave(comMatchIdRef.current);
                    }
                    setConfirmLeaveOpen(false);
                    onLeave();
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-[#ff8b7b]/50 text-[#ffb4a8] hover:bg-[#ff8b7b]/15 font-semibold text-xs cursor-pointer"
                >
                  {mode === 'online' && onlineSession?.mode === 'friend' ? 'COM代行で完全退出' : '途中退出する'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Round Result / Match Over Overlay */}
        {(viewState.phase === 'round-result' || viewState.phase === 'result') && viewState.result && (
          <div className="absolute inset-0 z-40 flex items-center justify-center p-3 bg-black/65">
            <div className="w-full max-w-lg max-h-[min(90dvh,100%)] flex flex-col p-4 sm:p-5 rounded-xl border border-[#e1bc70]/45 bg-[#0b231c] text-[#eef4ee] shadow-2xl">
              <div className="flex-1 min-h-0 overflow-y-auto emerald-scroll pr-1">
              {viewState.phase === 'result' ? (
                <>
                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-bold text-[#e1bc70]">
                        {totalPlayedRounds > 10 ? `全${totalPlayedRounds}局終了（プレーオフ含む）` : '全10局終了'}
                      </div>
                      <h2 className="font-display text-2xl font-bold text-white mt-0.5">最終結果</h2>
                    </div>
                    <div className="text-right text-xs font-mono-num tabular-nums text-[#9eb5a9] space-y-1">
                      <div>
                        {mode === 'online' && onlineSession?.mode === 'friend'
                          ? 'フレンド戦（レート参考値）'
                          : `現在レート R${mode === 'com' ? effectiveComRating : (profile?.rating ?? 1000)}`}
                      </div>
                      {lastEarnedRewardPoints &&
                        lastEarnedRewardPoints.matchKey === currentMatchKey &&
                        lastEarnedRewardPoints.points > 0 && (
                          <div
                            data-testid="match-reward-points"
                            className="inline-block px-2 py-0.5 rounded-md border border-[#83e3b4]/55 bg-[#0f3529] text-[11px] font-extrabold text-[#9cf0c5]"
                          >
                            +{lastEarnedRewardPoints.points}ポイント
                          </div>
                        )}
                    </div>
                  </div>

                  <div data-testid="final-result-standings" className="mt-4 space-y-2">
                    <div className="flex items-center justify-between px-3 text-[11px] font-semibold text-[#8da79a]">
                      <span>順位 / プレイヤー</span>
                      <div className="flex items-center gap-4">
                        <span className="w-16 text-right">点数</span>
                        <span className="w-16 text-right">レート増減</span>
                      </div>
                    </div>
                    {matchResultRows.map(row => (
                      <div
                        key={row.seat}
                        data-testid={`final-result-row-${row.seat}`}
                        className={`px-3.5 py-2.5 rounded-lg flex items-center justify-between gap-2 text-sm ${
                          row.seat === mySeat
                            ? 'bg-[#123429] border border-[#e1bc70]/45'
                            : 'bg-[#081914] border border-white/8'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono-num tabular-nums font-bold text-[#e1bc70] w-10 shrink-0">
                            {row.placement}位{row.isTie ? 'タイ' : ''}
                          </span>
                          <span className="font-semibold text-white truncate">{row.name}</span>
                        </div>
                        <div className="flex items-center gap-4 font-mono-num tabular-nums shrink-0">
                          <span
                            className={`w-16 text-right font-bold ${
                              row.score > 0 ? 'text-[#eef4ee]' : row.score < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'
                            }`}
                          >
                            {formatSignedInt(row.score)}点
                          </span>
                          <span
                            className={`w-16 text-right font-bold ${
                              row.ratingDelta === null
                                ? 'text-[#8da79a]'
                                : row.ratingDelta > 0
                                  ? 'text-[#83e3b4]'
                                  : row.ratingDelta < 0
                                    ? 'text-[#ff9e82]'
                                    : 'text-[#cbd8d1]'
                            }`}
                          >
                            {row.ratingDelta === null ? '—' : `${formatSignedInt(row.ratingDelta)}R`}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-[11px] font-bold text-[#e1bc70]">
                    <span>第{viewState.result.round}局</span>
                    {(viewState.result.playoff || viewState.result.allLastReplay || viewState.result.replayAllLast) && (
                      <span className="px-1.5 py-0.5 rounded bg-[#f59e0b]/20 border border-[#f59e0b]/50 text-[#fcd34d] text-[10px]">
                        最下位同点 · プレーオフへ
                      </span>
                    )}
                  </div>
                  <h2 className="font-display text-2xl font-bold text-white mt-0.5">
                    {viewState.result.allTakeLoss
                      ? '20点全取り負け'
                      : viewState.result.made
                        ? 'ナポレオン側の勝ち'
                        : '連合側の勝ち'}
                  </h2>
                  <p className="text-xs text-[#b5c7bd] mt-1">
                    {viewState.result.bid}{viewState.result.suit}
                    {viewState.result.solo ? '（ひとり立ち）' : ''} · {viewState.result.points}点
                    {typeof viewState.result.nap === 'number' && viewState.players[viewState.result.nap]
                      ? ` · ナポレオン ${viewState.players[viewState.result.nap].name}`
                      : ''}
                    {!viewState.result.solo &&
                    typeof viewState.result.deputy === 'number' &&
                    viewState.players[viewState.result.deputy]
                      ? ` · 副官 ${viewState.players[viewState.result.deputy].name}`
                      : ''}
                    {viewState.result.allianceKittyPoints ? ` · 捨て札 ${viewState.result.allianceKittyPoints}点` : ''}
                    {(() => {
                      const roundMult = Number(viewState.result.mult ?? viewState.mult ?? 1);
                      const isAllLast = viewState.result.round >= 10;
                      if (roundMult <= 1 && !isAllLast) return null;
                      const totalMult = roundMult * (isAllLast ? 2 : 1);
                      return (
                        <>
                          {roundMult > 1 ? ` · オールグリーン${roundMult}倍` : ''}
                          {isAllLast ? ' · オーラス2倍' : ''}
                          <span className="text-[#f4d78e] font-bold">{`（得点${totalMult}倍）`}</span>
                        </>
                      );
                    })()}
                  </p>
                  {viewState.result.made && !viewState.result.allTakeLoss && (viewState.result.solo ? viewState.result.bid >= 15 : viewState.result.bid >= 16) && (() => {
                    if (viewState.result.solo) {
                      const { napoleon: napBonus, coalition: otherPenalty } = computeSoloHighBidBonuses(viewState.result.bid);
                      return (
                        <p className="mt-1.5 text-[11px] font-bold text-[#83e3b4] font-mono-num tabular-nums">
                          一人立ちボーナス（{viewState.result.bid}勝）：ナポレオン +{napBonus}R / 他全員 {otherPenalty}R
                        </p>
                      );
                    }
                    const allyPenalty = viewState.result.bid >= 18 ? -3 : viewState.result.bid === 17 ? -2 : -1;
                    const napBonus = -3 * allyPenalty;
                    return (
                      <p className="mt-1.5 text-[11px] font-bold text-[#83e3b4] font-mono-num tabular-nums">
                        高宣言ボーナス（{viewState.result.bid}勝）：ナポレオン +{napBonus}R / 連合側 各{allyPenalty}R
                      </p>
                    );
                  })()}

                  <div className="mt-4 space-y-1.5">
                    {(() => {
                      const friendNextReady =
                        mode === 'online' && onlineSession?.mode === 'friend'
                          ? viewState.nextRoundReady
                          : null;
                      return viewState.players
                        .map((pl, idx) => {
                          const isNapSeat = viewState.result.nap === idx;
                          const isDepSeat = !viewState.result.solo && viewState.result.deputy === idx;
                          return {
                            idx,
                            name: pl.name,
                            player: pl,
                            roleTag: isNapSeat ? 'NAP' : isDepSeat ? '副官' : '連合',
                            roleClass: isNapSeat
                              ? 'text-[#f4d78e]'
                              : isDepSeat
                                ? 'text-[#83e3b4]'
                                : 'text-[#8da79a]',
                            total: Number(viewState.result.matchScores[idx] ?? 0),
                            delta: Array.isArray(viewState.result.scoreChanges)
                              ? (typeof viewState.result.scoreChanges[idx] === 'number'
                                ? viewState.result.scoreChanges[idx]
                                : viewState.result.scoreChanges[idx]?.delta ?? 0)
                              : 0,
                            placement: Array.isArray(viewState.result.placements) && typeof viewState.result.placements[idx] === 'number'
                              ? viewState.result.placements[idx]
                              : null,
                          };
                        })
                        .sort((a: { total: number }, b: { total: number }) => b.total - a.total)
                        .map((row: { idx: number; name: string; player: (typeof viewState.players)[number]; roleTag: string; roleClass: string; total: number; delta: number; placement: number | null }, rank: number) => {
                          const seatBadge = friendNextReady
                            ? resolveFriendSeatReadyDisplay(row.player, Boolean(friendNextReady.ready?.[row.idx]))
                            : null;
                          const badgeCls =
                            seatBadge?.kind === 'ready'
                              ? 'border-[#83e3b4]/50 bg-[#0f3529] text-[#a3f4cb]'
                              : seatBadge?.kind === 'waiting'
                                ? 'border-[#e1bc70]/40 bg-[#251f0e] text-[#f4d78e]'
                                : seatBadge?.kind === 'disconnected-waiting'
                                  ? 'border-[#ff8b7b]/50 bg-[#3a1916] text-[#ffb4a8]'
                                  : seatBadge?.kind === 'disconnected-ready'
                                    ? 'border-[#83e3b4]/40 bg-[#102c23] text-[#9eecc4]'
                                    : seatBadge?.kind === 'bot'
                                      ? 'border-white/15 bg-white/5 text-[#8ea59a]'
                                      : 'border-white/10 bg-white/5 text-[#6d8277]';
                          return (
                            <div
                              key={row.idx}
                              className={`px-3 py-2 rounded-lg text-xs ${
                                row.idx === mySeat ? 'bg-[#123429] border border-[#e1bc70]/35' : 'bg-[#081914]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                                  <span className="font-mono-num tabular-nums font-bold text-[#e1bc70] shrink-0">{row.placement ?? (rank + 1)}位</span>
                                  <span className="font-semibold text-white truncate">{row.name}</span>
                                  <span className={`shrink-0 text-[10px] font-bold ${row.roleClass}`}>{row.roleTag}</span>
                                  {seatBadge && (
                                    <span
                                      data-testid={`next-round-seat-status-${row.idx}`}
                                      className={`shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-semibold whitespace-nowrap ${badgeCls}`}
                                    >
                                      {seatBadge.label}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2.5 sm:gap-3 font-mono-num tabular-nums shrink-0">
                                  <span className={row.delta >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                                    {row.delta >= 0 ? `+${row.delta}` : row.delta}
                                  </span>
                                  <strong className="text-white w-9 sm:w-10 text-right">{row.total}</strong>
                                </div>
                              </div>
                            </div>
                          );
                        });
                    })()}
                  </div>
                </>
              )}

              {/* Same-Member Rematch Status Panel (Online Final Result) */}
              {viewState.phase === 'result' && mode === 'online' && rematchState && (
                <div
                  data-testid="result-rematch-panel"
                  className="mt-4 p-3 rounded-lg border border-[#83e3b4]/35 bg-[#09211a] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-[#9cf0c5]">
                      同じメンバーで再戦
                      {rematchState.code ? ` · ${rematchState.code}` : ''}
                    </span>
                    <span className="font-mono-num font-bold text-[#f4d78e]">
                      待機 {rematchState.readyCount}/{rematchState.activeCount}人
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {rematchState.members.map(m => {
                      const label =
                        m.status === 'ready'
                          ? '準備OK'
                          : m.status === 'left'
                            ? '退出'
                            : m.inLobby
                              ? 'ロビー待機'
                              : '確認中';
                      const cls =
                        m.status === 'ready'
                          ? 'border-[#83e3b4]/55 bg-[#0f3529] text-[#a3f4cb]'
                          : m.status === 'left'
                            ? 'border-white/10 bg-white/5 text-[#6d8277] line-through'
                            : 'border-white/15 bg-[#0d261f] text-[#cbd8d1]';
                      return (
                        <span
                          key={m.seat}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-semibold ${cls}`}
                        >
                          <span className="truncate max-w-[84px]">{m.username}</span>
                          <span className="opacity-80">{label}</span>
                        </span>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-[#8eb0a1]">
                    「ロビーへ戻る」を押しても同じメンバーの再戦マッチングは維持されます。
                  </p>
                </div>
              )}
              </div>

              {(() => {
                const canViewHandsOrTricks = mode === 'com' || (mode === 'online' && onlineSession?.mode === 'friend');
                const hasHands = canViewHandsOrTricks && Array.isArray(viewState.result.roundHands) && viewState.result.roundHands.length > 0;
                const hasTricks = canViewHandsOrTricks && Array.isArray(viewState.result.roundTrickLogs) && viewState.result.roundTrickLogs.length > 0;
                const hasRatingDetail =
                  viewState.phase === 'result' &&
                  (Array.isArray(viewState.result.ratingChanges) || matchRatingTimeline.length > 0);
                const canOpenDetail = hasRatingDetail || hasHands || hasTricks;
                const friendNextRoundReady =
                  viewState.phase === 'round-result' &&
                  mode === 'online' &&
                  onlineSession?.mode === 'friend'
                    ? viewState.nextRoundReady
                    : null;
                const myNextRoundReady = Boolean(friendNextRoundReady?.ready?.[mySeat]);
                return (
                  <div className="mt-3 pt-3 border-t border-[#e1bc70]/20 shrink-0 flex flex-wrap items-center gap-2 justify-end">
                    {friendNextRoundReady && (
                      <div
                        data-testid="next-round-wait-banner"
                        className="w-full flex items-center justify-between gap-2 text-[11px] text-[#9eb5a9]"
                      >
                        <span>全員の確認で次の局へ進みます</span>
                        <span data-testid="next-round-ready-count" className="font-mono-num font-bold text-[#f4d78e] shrink-0">
                          {friendNextRoundReady.readyCount}/{friendNextRoundReady.requiredCount}人
                        </span>
                      </div>
                    )}
                    <div className="mr-auto flex items-center gap-2">
                      {canOpenDetail && (
                        <button
                          type="button"
                          data-testid="open-round-detail-btn"
                          onClick={() => {
                            setResultDetailTab(viewState.phase === 'result' ? 'rating' : (hasHands ? 'hands' : 'tricks'));
                            setResultDetailOpen(true);
                          }}
                          className="min-h-[40px] px-4 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#102c23] hover:bg-[#173c30] text-xs font-bold text-[#f4d78e] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <ScrollText className="w-3.5 h-3.5" />
                          詳細
                        </button>
                      )}
                      <button
                        type="button"
                        data-testid="overlay-open-peak-ranking-btn"
                        onClick={() => setPeakRankingOpen(true)}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#102c23] hover:bg-[#173c30] text-xs font-bold text-[#f4d78e] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Trophy className="w-3.5 h-3.5" />
                        最高宣言ランキング
                      </button>
                    </div>
                    {viewState.phase === 'result' ? (
                      <>
                        <button
                          type="button"
                          data-testid="return-lobby-btn"
                          onClick={onReturnLobby}
                          className="min-h-[42px] px-4 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#102c23] hover:bg-[#173c30] text-xs font-bold text-[#f6ecd6] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          ロビーへ戻る
                        </button>
                        {mode === 'online' && rematchState && onToggleRematchReady && (
                          <button
                            type="button"
                            data-testid="result-rematch-btn"
                            onClick={() => onToggleRematchReady(rematchState.myStatus !== 'ready')}
                            className={`min-h-[42px] px-5 py-2 rounded-lg font-bold text-xs cursor-pointer transition-colors ${
                              rematchState.myStatus === 'ready'
                                ? 'border border-[#83e3b4]/60 bg-[#123d2f] hover:bg-[#184c3b] text-[#a8f5ce]'
                                : 'bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019]'
                            }`}
                          >
                            {rematchState.myStatus === 'ready'
                              ? `再戦待機中 (${rematchState.readyCount}/${rematchState.activeCount}) · 解除`
                              : '同じメンバーで再戦'}
                          </button>
                        )}
                        {mode === 'online' && rematchState?.canStartNow && onRematchStartNow && (
                          <button
                            type="button"
                            onClick={onRematchStartNow}
                            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#83e3b4] hover:bg-[#9eecc4] text-[#072017] font-bold text-xs cursor-pointer"
                          >
                            COM補充して今すぐ再戦
                          </button>
                        )}
                        {mode === 'online' && rematchState?.canRequeueGroup && onRematchStartNow && (
                          <button
                            type="button"
                            onClick={onRematchStartNow}
                            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#83e3b4] hover:bg-[#9eecc4] text-[#072017] font-bold text-xs cursor-pointer"
                          >
                            このメンバーでレート戦募集
                          </button>
                        )}
                        {mode === 'online' && onlineSession?.mode === 'ranked' && (
                          <button
                            type="button"
                            onClick={onRequeueRanked}
                            className="min-h-[42px] px-4 py-2 rounded-lg border border-white/20 hover:bg-white/10 text-xs text-[#dce6e0] cursor-pointer"
                          >
                            別メンバーでレート戦
                          </button>
                        )}
                        {mode === 'com' && (
                          <button
                            type="button"
                            onClick={() => sendAction({ type: 'restart-match' })}
                            className="min-h-[42px] px-5 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs cursor-pointer"
                          >
                            もう一度COM戦
                          </button>
                        )}
                      </>
                    ) : friendNextRoundReady ? (
                      <button
                        type="button"
                        data-testid="next-round-btn"
                        onClick={() => sendAction({ type: 'next-round' })}
                        className={`min-h-[40px] px-4 py-2 rounded-lg font-bold text-xs cursor-pointer whitespace-nowrap transition-colors ${
                          myNextRoundReady
                            ? 'border border-[#83e3b4]/60 bg-[#123d2f] hover:bg-[#184c3b] text-[#a8f5ce]'
                            : 'bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019]'
                        }`}
                      >
                        {myNextRoundReady
                          ? `次の局へ待機中（${friendNextRoundReady.readyCount}/${friendNextRoundReady.requiredCount}人）· 解除`
                          : viewState.playoff
                            ? 'プレーオフへ進む'
                            : `第${viewState.round + 1}局へ`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="next-round-btn"
                        onClick={() => sendAction({ type: 'next-round' })}
                        className="min-h-[40px] px-5 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs cursor-pointer"
                      >
                        {viewState.playoff ? 'プレーオフへ進む' : `第${viewState.round + 1}局へ`}
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>
        )}

        {/* Expanded Detail Modal (Match Rating History, Everyone's Hands & Per-Trick History) */}
        {(viewState.phase === 'round-result' || viewState.phase === 'result') &&
          viewState.result &&
          resultDetailOpen && (() => {
            const canViewHandsOrTricks = mode === 'com' || (mode === 'online' && onlineSession?.mode === 'friend');
            const handsList: Array<{ seat: number; role: string; cards: Card[] }> =
              canViewHandsOrTricks && Array.isArray(viewState.result.roundHands)
                ? viewState.result.roundHands
                : [];
            const trickLogs: Array<{
              trickNo: number;
              leadSeat: number;
              winner: number;
              faceCount: number;
              plays: Array<{ seat: number; card: Card }>;
            }> =
              canViewHandsOrTricks && Array.isArray(viewState.result.roundTrickLogs)
                ? viewState.result.roundTrickLogs
                : [];
            const hasHands = handsList.length > 0;
            const hasTricks = trickLogs.length > 0;
            const hasRatingDetail =
              viewState.phase === 'result' &&
              (Array.isArray(viewState.result.ratingChanges) || matchRatingTimeline.length > 0);
            if (!hasRatingDetail && !hasHands && !hasTricks) return null;

            const activeTab: 'rating' | 'hands' | 'tricks' =
              resultDetailTab === 'rating' && hasRatingDetail
                ? 'rating'
                : resultDetailTab === 'tricks' && hasTricks
                  ? 'tricks'
                  : resultDetailTab === 'hands' && hasHands
                    ? 'hands'
                    : hasRatingDetail
                      ? 'rating'
                      : hasHands
                        ? 'hands'
                        : 'tricks';

            const tabCount = [hasRatingDetail, hasHands, hasTricks].filter(Boolean).length;
            const totalTimelineRounds = matchRatingTimeline.length || viewState.result.round || 10;
            const lastTimelineEntry = matchRatingTimeline.length > 0 ? matchRatingTimeline[matchRatingTimeline.length - 1] : null;
            const finalRoundShortLabel =
              lastTimelineEntry && lastTimelineEntry.playoffNumber > 0
                ? `PO${lastTimelineEntry.playoffNumber}`
                : '第10局';

            return (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center pt-[calc(0.5rem+var(--safe-top))] pb-[calc(0.5rem+var(--safe-bottom))] pl-[calc(0.5rem+var(--safe-left))] pr-[calc(0.5rem+var(--safe-right))] sm:pt-[calc(1.25rem+var(--safe-top))] sm:pb-[calc(1.25rem+var(--safe-bottom))] sm:pl-[calc(1.25rem+var(--safe-left))] sm:pr-[calc(1.25rem+var(--safe-right))] bg-black/75"
                onClick={() => setResultDetailOpen(false)}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="round-detail-modal-title"
                  data-testid="round-detail-modal"
                  onClick={e => e.stopPropagation()}
                  className="w-full max-w-4xl max-h-[min(92dvh,calc(100dvh-var(--safe-top)-var(--safe-bottom)-1rem))] flex flex-col p-4 sm:p-6 rounded-2xl border border-[#e1bc70]/50 bg-[#0b231c] text-[#eef4ee] shadow-2xl"
                >
                  <div className="flex items-start justify-between gap-3 shrink-0">
                    <div>
                      <div className="text-xs font-bold text-[#e1bc70]">
                        {activeTab === 'rating'
                          ? (totalTimelineRounds > 10
                              ? `全${totalTimelineRounds}局（プレーオフ含む）レート算出経緯`
                              : '全10局レート算出経緯')
                          : `${viewState.phase === 'result' ? finalRoundShortLabel : `第${viewState.result.round}局`} · ${viewState.result.bid}${viewState.result.suit} · 獲得 ${viewState.result.points}点`}
                      </div>
                      <h3 id="round-detail-modal-title" className="font-display text-xl sm:text-2xl font-bold text-white mt-0.5">
                        {activeTab === 'rating'
                          ? 'レート増減の詳細'
                          : viewState.phase === 'result'
                            ? `対局詳細（レート経緯・${finalRoundShortLabel}）`
                            : '対局詳細（手札・毎トリック）'}
                      </h3>
                    </div>
                    <button
                      type="button"
                      data-testid="close-round-detail-btn"
                      aria-label="詳細を閉じる"
                      onClick={() => setResultDetailOpen(false)}
                      className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-white/15 bg-[#081914] hover:bg-[#123429] text-[#cbd8d1] hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div
                    data-testid="round-detail-tabs-panel"
                    className="mt-4 flex-1 min-h-0 flex flex-col gap-3"
                  >
                    {tabCount > 1 && (
                      <div
                        role="tablist"
                        aria-label="結果詳細の切り替え"
                        className={`grid ${tabCount === 3 ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 p-1 rounded-xl bg-[#05110d] border border-[#e1bc70]/25 shrink-0`}
                      >
                        {hasRatingDetail && (
                          <button
                            type="button"
                            role="tab"
                            id="tab-rating-history"
                            data-testid="tab-rating-history"
                            aria-selected={activeTab === 'rating'}
                            aria-controls="panel-rating-history"
                            onClick={() => setResultDetailTab('rating')}
                            className={`min-h-[40px] px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-sm font-bold cursor-pointer whitespace-nowrap truncate ${
                              activeTab === 'rating'
                                ? 'bg-[#e1bc70] text-[#0c2019] shadow-sm'
                                : 'text-[#b5c7bd] hover:text-white hover:bg-[#0e2a21]'
                            }`}
                          >
                            レート経緯
                          </button>
                        )}
                        <button
                          type="button"
                          role="tab"
                          id="tab-round-hands"
                          data-testid="tab-round-hands"
                          aria-selected={activeTab === 'hands'}
                          aria-controls="panel-round-hands"
                          disabled={!hasHands}
                          onClick={() => setResultDetailTab('hands')}
                          className={`min-h-[40px] px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-sm font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap truncate ${
                            activeTab === 'hands'
                              ? 'bg-[#e1bc70] text-[#0c2019] shadow-sm'
                              : 'text-[#b5c7bd] hover:text-white hover:bg-[#0e2a21]'
                          }`}
                        >
                          {viewState.phase === 'result' ? `${finalRoundShortLabel}の手札` : 'みんなの手札'}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          id="tab-round-tricks"
                          data-testid="tab-round-tricks"
                          aria-selected={activeTab === 'tricks'}
                          aria-controls="panel-round-tricks"
                          disabled={!hasTricks}
                          onClick={() => setResultDetailTab('tricks')}
                          className={`min-h-[40px] px-1.5 sm:px-3 py-1.5 rounded-lg text-[11px] sm:text-sm font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap truncate ${
                            activeTab === 'tricks'
                              ? 'bg-[#e1bc70] text-[#0c2019] shadow-sm'
                              : 'text-[#b5c7bd] hover:text-white hover:bg-[#0e2a21]'
                          }`}
                        >
                          {viewState.phase === 'result' ? `${finalRoundShortLabel}トリック` : `毎トリック (${trickLogs.length})`}
                        </button>
                      </div>
                    )}

                    <div className="flex-1 min-h-0 overflow-y-auto emerald-scroll pr-1">
                      {activeTab === 'rating' && hasRatingDetail && (
                        <MatchRatingDetailPanel
                          rows={matchResultRows}
                          timeline={matchRatingTimeline}
                          mySeat={mySeat}
                          isFriendMode={mode === 'online' && onlineSession?.mode === 'friend'}
                          currentRating={mode === 'com' ? effectiveComRating : (profile?.rating ?? null)}
                        />
                      )}

                      {activeTab === 'hands' && hasHands && (
                        <div
                          role="tabpanel"
                          id="panel-round-hands"
                          aria-labelledby="tab-round-hands"
                          data-testid="round-hands-panel"
                          className="space-y-3"
                        >
                          {handsList.map(entry => {
                            const seatPlayer = viewState.players[entry.seat];
                            const roleBadgeCls =
                              entry.role === 'ナポレオン'
                                ? 'border-[#e1bc70]/60 bg-[#e1bc70]/20 text-[#f4d78e]'
                                : entry.role === '副官'
                                  ? 'border-[#83e3b4]/55 bg-[#0f3529] text-[#83e3b4]'
                                  : 'border-white/15 bg-white/5 text-[#b5c7bd]';
                            return (
                              <div
                                key={entry.seat}
                                data-testid={`round-hand-seat-${entry.seat}`}
                                className={`rounded-xl px-3 py-2.5 sm:px-4 sm:py-3 ${
                                  entry.seat === mySeat
                                    ? 'bg-[#123429]/85 border border-[#e1bc70]/40'
                                    : 'bg-[#081914]/90 border border-white/10'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className={`px-2 py-0.5 rounded border text-[11px] font-bold shrink-0 ${roleBadgeCls}`}>
                                      {entry.role}
                                    </span>
                                    <span className="text-sm font-bold text-white truncate">
                                      {seatPlayer?.name ?? `Seat ${entry.seat + 1}`}
                                    </span>
                                  </div>
                                  <span className="text-xs font-mono-num tabular-nums text-[#8da79a] shrink-0">
                                    {entry.cards.length}枚
                                  </span>
                                </div>
                                <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 sm:gap-2">
                                  {entry.cards.map(c => (
                                    <PlayingCard
                                      key={c.id}
                                      card={c}
                                      size="sm"
                                      className="!w-full !h-[60px] sm:!h-[76px]"
                                    />
                                  ))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {activeTab === 'tricks' && hasTricks && (
                        <div
                          role="tabpanel"
                          id="panel-round-tricks"
                          aria-labelledby="tab-round-tricks"
                          data-testid="round-tricks-panel"
                          className="grid grid-cols-1 lg:grid-cols-2 gap-3"
                        >
                          {trickLogs.map(t => {
                            const winnerName = viewState.players[t.winner]?.name ?? `Seat ${t.winner + 1}`;
                            return (
                              <div
                                key={t.trickNo}
                                data-testid={`round-trick-row-${t.trickNo}`}
                                className="rounded-xl px-3 py-2.5 bg-[#081914]/90 border border-white/12 space-y-2"
                              >
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="px-2 py-0.5 rounded bg-[#14392d] border border-[#e1bc70]/40 font-mono-num tabular-nums font-bold text-[#f4d78e] shrink-0">
                                      {t.trickNo + 1}巡目
                                    </span>
                                    <span className="text-[#cbd8d1] truncate">
                                      勝者: <strong className="text-white">{winnerName}</strong>
                                    </span>
                                  </div>
                                  <span
                                    className={`px-2 py-0.5 rounded font-mono-num tabular-nums shrink-0 ${
                                      t.faceCount > 0
                                        ? 'bg-[#e1bc70]/20 text-[#f4d78e] font-bold'
                                        : 'bg-white/5 text-[#7f978c]'
                                    }`}
                                  >
                                    絵札 {t.faceCount}枚
                                  </span>
                                </div>
                                <div className="grid grid-cols-5 gap-1.5 sm:gap-2">
                                  {t.plays.map((play, playIdx) => {
                                    const pName = viewState.players[play.seat]?.name ?? `P${play.seat + 1}`;
                                    const isWin = play.seat === t.winner;
                                    const isLead = playIdx === 0;
                                    return (
                                      <div
                                        key={`${t.trickNo}-${play.seat}-${play.card.id}`}
                                        className={`flex flex-col items-center gap-1 p-1.5 rounded-lg border ${
                                          isWin
                                            ? 'border-[#e1bc70]/85 bg-[#e1bc70]/12'
                                            : 'border-white/10 bg-[#05110d]'
                                        }`}
                                      >
                                        <div className="w-full min-h-[16px] flex items-center justify-center gap-1 text-[10px] leading-none">
                                          {isLead && (
                                            <span className="px-1.5 py-[2px] rounded bg-[#1b4638] text-[#83e3b4] font-bold shrink-0">
                                              先
                                            </span>
                                          )}
                                          {isWin && (
                                            <span className="px-1.5 py-[2px] rounded bg-[#e1bc70] text-[#0c2019] font-extrabold shrink-0">
                                              勝
                                            </span>
                                          )}
                                          {!isLead && !isWin && <span className="h-[14px]" aria-hidden="true" />}
                                        </div>
                                        <PlayingCard
                                          card={play.card}
                                          size="sm"
                                          className="!w-full !h-[58px] sm:!h-[68px]"
                                        />
                                        <span
                                          className={`w-full text-center truncate text-[10px] sm:text-[11px] leading-tight ${
                                            play.seat === mySeat
                                              ? 'text-[#f4d78e] font-bold'
                                              : isWin
                                                ? 'text-white font-semibold'
                                                : 'text-[#9eb5a9]'
                                          }`}
                                          title={pName}
                                        >
                                          {pName}
                                        </span>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                          {trickLogs.length > 0 && trickLogs.length < 10 && (
                            <p className="lg:col-span-2 text-xs text-[#8da79a] text-center pt-1">
                              ※ 第{trickLogs.length}トリックで勝敗が確定し終了しました
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 pt-3 border-t border-[#e1bc70]/20 shrink-0 flex justify-end">
                    <button
                      type="button"
                      data-testid="close-round-detail-footer-btn"
                      onClick={() => setResultDetailOpen(false)}
                      className="min-h-[40px] px-5 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs cursor-pointer"
                    >
                      閉じる
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
      </div>

      {/* Bottom Hand Dock — Overlapping fan on mobile so all 10 cards stay visible without scrolling */}
      <div className="shrink-0 pt-1 pb-1 relative">
        {stampMenuOpen && (
          <div
            role="dialog"
            aria-label="スタンプ"
            data-testid="bankara-stamp-menu"
            className="absolute bottom-full left-1 mb-2 z-40 w-[min(420px,94vw)] p-2.5 rounded-xl border border-[#e1bc70]/50 bg-[#071813]/98 shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-md"
          >
            {loadoutEntries.length === 0 ? (
              <div
                data-testid="bankara-stamp-empty"
                className="px-3 py-3 text-center text-xs text-[#b5c7bd] leading-relaxed"
              >
                装備中のスタンプがありません。ロビーの「スタンプ・ガチャ」から最大4個までセットできます。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2" data-testid="bankara-stamp-grid">
                {loadoutEntries.map(({ rawId, stamp }) => {
                  const onCooldown = stampCooldownUntil > 0;
                  return (
                    <button
                      key={rawId}
                      type="button"
                      disabled={onCooldown}
                      aria-label={stamp.text}
                      title={stamp.text}
                      data-testid={`bankara-stamp-option-${stamp.id}`}
                      onClick={() => handleSendStamp(rawId, stamp)}
                      className="group min-h-[84px] p-1.5 rounded-xl border border-white/12 bg-[#0e2a22] hover:border-[#e1bc70]/70 hover:bg-[#14392e] disabled:opacity-45 flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <StampArtwork stampId={rawId} size="xl" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[11px] text-[#9eb2a7] px-1 mb-1">
          <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap">
            <span>手札 ({viewState.myHand.length}枚)</span>
            <button
              type="button"
              onClick={toggleQuickPlay}
              aria-pressed={quickPlay}
              className={`px-2 py-0.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap ${
                quickPlay
                  ? 'border-[#e1bc70]/65 bg-[#e1bc70]/20 text-[#f4d78e]'
                  : 'border-white/15 bg-white/5 text-[#9eb2a7] hover:text-white'
              }`}
            >
              ワンタップ出し: {quickPlay ? 'ON' : 'OFF'}
            </button>
            <button
              type="button"
              data-testid="bankara-stamp-btn"
              onClick={() => {
                setStampMenuOpen(o => {
                  const next = !o;
                  if (next) setFriendChatOpen(false);
                  return next;
                });
              }}
              aria-expanded={stampMenuOpen}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold transition-colors whitespace-nowrap ${
                stampMenuOpen
                  ? 'border-[#e1bc70]/75 bg-[#e1bc70]/25 text-[#f4d78e]'
                  : 'border-[#e1bc70]/35 bg-[#123127]/90 text-[#f4d78e] hover:border-[#e1bc70]/70'
              }`}
            >
              <MessageSquare className="w-3 h-3" />
              スタンプ
            </button>
            {isFriendOnline && onSendFriendChat && (
              <button
                type="button"
                data-testid="friend-chat-toggle-btn"
                aria-label={friendChatOpen ? 'チャットを閉じる' : 'チャットを開く'}
                aria-expanded={friendChatOpen}
                onClick={() => {
                  setFriendChatOpen(o => {
                    const next = !o;
                    if (next) {
                      setStampMenuOpen(false);
                      const maxId =
                        friendChatMessages.length > 0
                          ? friendChatMessages[friendChatMessages.length - 1].id
                          : 0;
                      setFriendChatLastReadId(prev => Math.max(prev, maxId));
                    }
                    return next;
                  });
                }}
                className={`relative min-h-[44px] min-w-[44px] flex items-center justify-center gap-1 px-2.5 py-1.5 rounded border text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  friendChatOpen
                    ? 'border-[#83e3b4]/75 bg-[#123c2f] text-[#a8f5ce]'
                    : 'border-[#e1bc70]/35 bg-[#123127]/90 text-[#f4d78e] hover:border-[#e1bc70]/70'
                }`}
              >
                <MessageCircle className="w-3 h-3" />
                <span>チャット</span>
                {friendChatUnreadCount > 0 && (
                  <span
                    data-testid="friend-chat-unread-badge"
                    className="ml-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#e05245] text-white font-mono-num text-[9px] font-extrabold inline-flex items-center justify-center leading-none"
                  >
                    {friendChatUnreadCount > 99 ? '99+' : friendChatUnreadCount}
                  </span>
                )}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {turnTimerDisplay && (
              <div
                data-testid="turn-timer"
                aria-label="制限時間"
                className={`flex items-center gap-2 px-2 py-0.5 rounded-md border text-[11px] font-mono-num font-bold shadow-sm ${
                  turnTimerDisplay.inBank
                    ? 'bg-[#361714]/95 border-[#ff8b7b]/70 text-[#ffb4a8]'
                    : 'bg-[#0b261e]/95 border-[#e1bc70]/60 text-[#f4d78e]'
                }`}
              >
                <span className="flex items-baseline gap-0.5 leading-none">
                  <span className={`text-sm font-extrabold ${turnTimerDisplay.inBank ? 'text-[#ff8b7b]' : 'text-white'}`}>
                    {turnTimerDisplay.freeLeft}
                  </span>
                  <span className={turnTimerDisplay.inBank ? 'text-[#ffd0c7]' : 'text-[#e1bc70]'}>
                    +{turnTimerDisplay.bankLeft}
                  </span>
                  <span className="text-[9px] font-sans opacity-80 ml-0.5">秒</span>
                </span>
                <div className="w-12 sm:w-16 h-1.5 rounded-full bg-white/12 overflow-hidden">
                  <div
                    className={`h-full transition-[width] duration-100 ease-linear ${
                      turnTimerDisplay.inBank ? 'bg-[#ff7f6e]' : 'bg-[#e1bc70]'
                    }`}
                    style={{ width: `${Math.round(turnTimerDisplay.barFraction * 100)}%` }}
                  />
                </div>
              </div>
            )}
            {viewState.phase === 'play' && viewState.activeSeat === mySeat && (
              <span className="text-[#f4d78e] font-bold">あなたの番</span>
            )}
          </div>
        </div>
        {(() => {
          const isDiscardPhase = viewState.phase === 'discard' && viewState.activeSeat === mySeat;
          const isCallPhase = viewState.phase === 'call' && viewState.activeSeat === mySeat;
          const isPlayPhase = viewState.phase === 'play' && viewState.activeSeat === mySeat;
          return (
            <div
              data-testid="hand-tray"
              className={
                isDiscardPhase
                  ? 'grid grid-cols-6 justify-items-center gap-x-1.5 gap-y-2.5 pt-2.5 pb-1.5 px-1.5 sm:flex sm:items-end sm:justify-center sm:gap-1 sm:pt-3 sm:pb-1 sm:px-1'
                  : 'flex items-end justify-center pt-3 pb-1 px-1 overflow-x-auto sm:overflow-visible emerald-scroll'
              }
            >
              {viewState.myHand.map((card, i) => {
                const isLegal = isPlayPhase ? viewState.myLegalIds.has(card.id) : (isDiscardPhase || isCallPhase);
                const isSelected = isDiscardPhase
                  ? discardSet.has(card.id)
                  : isCallPhase
                    ? callCandidateId === card.id
                    : selectedPlayCardId === card.id;
                const overlapClass = isDiscardPhase
                  ? (isSelected ? '!translate-y-[-6px] sm:!-translate-y-3' : '')
                  : i === 0
                    ? ''
                    : viewState.myHand.length > 10
                      ? '-ml-[14px] sm:ml-1'
                      : '-ml-[12px] sm:ml-1.5';

                return (
                  <PlayingCard
                    key={card.id}
                    card={card}
                    size="md"
                    className={overlapClass}
                    playable={isLegal}
                    selected={isSelected}
                    disabled={isPlayPhase && !isLegal}
                    onClick={
                      isDiscardPhase
                        ? () => {
                            setDiscardSet(prev => {
                              const next = new Set(prev);
                              if (next.has(card.id)) next.delete(card.id);
                              else if (next.size < 2) next.add(card.id);
                              return next;
                            });
                          }
                        : isCallPhase
                          ? () => {
                              setCallSuit(card.suit);
                              setCallRank(card.rank);
                            }
                          : isPlayPhase && isLegal
                            ? () => {
                                if (quickPlay || selectedPlayCardId === card.id) {
                                  setSelectedPlayCardId(null);
                                  sendAction({ type: 'play', card: card.id });
                                } else {
                                  setSelectedPlayCardId(card.id);
                                }
                              }
                            : undefined
                    }
                  />
                );
              })}
            </div>
          );
        })()}
      </div>

      {isFriendOnline && friendChatOpen && onSendFriendChat && (
        <FriendChatPanel
          variant="drawer"
          messages={friendChatMessages}
          selfId={friendChatSelfId}
          wsConnected={wsConnected && isOnline}
          onSend={onSendFriendChat}
          onClose={() => setFriendChatOpen(false)}
          title={`友人戦チャット${onlineSession?.code ? `（${onlineSession.code}）` : ''}`}
        />
      )}

      {peakRankingOpen && (
        <PeakRankingView
          standings={peakStandings}
          mySeat={mySeat}
          completedRoundCount={completedRatingRounds.length}
          isMatchFinished={viewState.phase === 'result'}
          currentMatchRound={viewState.round}
          onClose={() => setPeakRankingOpen(false)}
        />
      )}
    </div>
  );
}
