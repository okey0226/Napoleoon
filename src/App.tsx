import { useCallback, useEffect, useRef, useState } from 'react';
import type { StrategyParams } from './game/constants.ts';
import {
  blendStrategyWeights,
  evolveWeightsFromRound,
  loadLocalLearnedWeights,
  normalizeBotStrategy,
  saveLocalLearnedWeights,
  type RoundLearningSample,
} from './game/ai-self-learn.ts';
import type {
  GameLogItem,
  OnlineGameSession,
  PastGameRecord,
  ScreenId,
  UserProfile,
} from './types/app.ts';
import type { RematchPublicView } from './game/rematch.ts';
import { soundFX } from './utils/sound.ts';
import {
  claimMatchPointsTx,
  ensureStampWallet,
  ensureUserProfile,
  equipCosmeticTx,
  fetchUserPastGames,
  pullGachaTx,
  recordMatchOutcomeToFirestore,
  savePastGameToFirestore,
  subscribeAuthState,
  updateStampLoadoutTx,
} from './firebase.ts';
import { FREE_STAMP_IDS } from './utils/rankedHelpers.ts';
import {
  computeMatchPointReward,
  createInitialStampWallet,
  enqueuePendingPointClaim,
  loadPendingPointClaims,
  removePendingPointClaim,
  savePendingPointClaims,
  updateStampLoadout,
  type PendingPointClaim,
  type StampWallet,
} from './utils/stampWallet.ts';
import type { CosmeticSlot, GachaCatalogItem } from './utils/stampShop.ts';
import {
  applyGuestComOutcome,
  COM_RATING_SEASON,
  MAX_PAST_GAMES,
  mergePastGames,
  normalizeRoomCode,
  parseRoomCodeFromLocation,
  type GuestComStats,
} from './utils/profileHelpers.ts';
import {
  computeUnuploadedPastGames,
  enqueuePendingOutcome,
  enqueuePendingPastGame,
  loadDurableGuestComStats,
  loadDurablePastGames,
  loadDurablePendingOutcomes,
  loadDurablePendingPastGames,
  loadLocalGuestComStatsSync,
  loadLocalPastGamesSync,
  removePendingOutcome,
  removePendingPastGame,
  saveDurableGuestComStats,
  saveDurablePastGames,
  saveDurablePendingOutcomes,
  saveDurablePendingPastGames,
  type PendingOutcomeRecord,
  type PendingPastGameRecord,
} from './utils/durableStorage.ts';
import { apiUrl, wsUrl } from './utils/network.ts';
import {
  registerPlayerForNotifications,
  sendTestPushNotification,
  showLocalMatchFoundNotification,
  subscribeToWebPush,
  unsubscribeFromWebPush,
  updateEmailNotificationPreference,
  type NotificationSettingsState,
} from './utils/pushNotifications.ts';
import { TitleScreen } from './components/TitleScreen.tsx';
import { ModeHub } from './components/ModeHub.tsx';
import { GameTable } from './components/GameTable.tsx';
import {
  clearComMatchSave,
  loadComMatchSave,
  type ComMatchSavePayload,
  type ComMatchSaveSummary,
} from './utils/comMatchSave.ts';
import { RulesModal, GameLogModal } from './components/Modals.tsx';
import { QuizView } from './components/QuizView.tsx';
import { StrategyLabView } from './components/StrategyLabView.tsx';
import { TrainingView } from './components/TrainingView.tsx';
import { NapPlanLabView } from './components/NapPlanLabView.tsx';
import { PastGamesView } from './components/PastGamesView.tsx';
import { ProfileView, type ProfileSubTab } from './components/ProfileView.tsx';
import { GachaView } from './components/GachaView.tsx';
import { CardSkinProvider } from './components/CardSkinContext.tsx';
import {
  mergeFriendChatMessages,
  normalizeFriendChatText,
  type FriendChatMessage,
} from './utils/friendChat.ts';

const GUEST_ID_KEY = 'nap_guest_id';
const ACTIVE_MATCH_KEY = 'nap_active_online_match_v1';
const CLIENT_ID_KEY = 'nap_client_id_v1';
const ACTIVE_MATCH_TTL_MS = 6 * 60 * 60 * 1000;

interface SavedActiveMatch {
  matchId: string;
  mode: 'ranked' | 'friend';
  reconnectToken?: string | null;
  uid?: string | null;
  savedAt?: number;
}

function loadSavedActiveMatch(): SavedActiveMatch | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_MATCH_KEY) || localStorage.getItem(ACTIVE_MATCH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.matchId === 'string' &&
      parsed.matchId &&
      (!parsed.savedAt || Date.now() - Number(parsed.savedAt) <= ACTIVE_MATCH_TTL_MS)
    ) {
      return parsed as SavedActiveMatch;
    }
    sessionStorage.removeItem(ACTIVE_MATCH_KEY);
    localStorage.removeItem(ACTIVE_MATCH_KEY);
    return null;
  } catch {
    return null;
  }
}

function saveActiveMatch(info: SavedActiveMatch | null): void {
  try {
    if (!info) {
      sessionStorage.removeItem(ACTIVE_MATCH_KEY);
      localStorage.removeItem(ACTIVE_MATCH_KEY);
    } else {
      const payload = JSON.stringify({ ...info, savedAt: Date.now() });
      sessionStorage.setItem(ACTIVE_MATCH_KEY, payload);
      localStorage.setItem(ACTIVE_MATCH_KEY, payload);
    }
  } catch {}
}

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,64}$/.test(existing)) return existing;
    const created = `cli-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    localStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return `cli-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function getOrCreateGuestId(): string {
  try {
    const existing = localStorage.getItem(GUEST_ID_KEY);
    if (existing) return existing;
    const created = `guest-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(GUEST_ID_KEY, created);
    return created;
  } catch {
    return 'guest-default';
  }
}



function initialScreen(): ScreenId {
  try {
    const params = new URLSearchParams(window.location.search);
    const sc = params.get('screen');
    if (sc === 'strategy') return 'strategy';
    if (sc === 'past-games') return 'past-games';
    if (sc === 'gacha') return 'gacha';
    if (sc === 'profile' || sc === 'shop' || sc === 'wardrobe') return 'profile';
    if (params.has('autostart')) return 'game';
    if (params.has('match')) return 'hub';
    if (parseRoomCodeFromLocation(window.location.pathname, window.location.search)) return 'hub';
    return 'title';
  } catch {
    return 'title';
  }
}

function initialProfileTab(): ProfileSubTab {
  try {
    const sc = new URLSearchParams(window.location.search).get('screen');
    if (sc === 'shop' || sc === 'gacha' || sc === 'wardrobe') return sc;
  } catch {}
  return 'account';
}

function parsePendingMatchFromLocation(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const m = (params.get('match') || '').trim();
    return /^[A-Za-z0-9_-]{4,32}$/.test(m) ? m : null;
  } catch {
    return null;
  }
}

export default function App() {
  const [screen, setScreen] = useState<ScreenId>(() => initialScreen());
  const [gameMode, setGameMode] = useState<'com' | 'online'>('com');
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [guestId] = useState<string>(() => getOrCreateGuestId());
  const [clientId] = useState<string>(() => getOrCreateClientId());
  const clientIdRef = useRef<string>(clientId);
  clientIdRef.current = clientId;
  const [guestComStats, setGuestComStats] = useState<GuestComStats>(() => loadLocalGuestComStatsSync());
  const [aiWeights, setAiWeights] = useState<StrategyParams>(() => normalizeBotStrategy(loadLocalLearnedWeights()));
  const [pastGames, setPastGames] = useState<PastGameRecord[]>(() => loadLocalPastGamesSync());
  const pastGamesRef = useRef<PastGameRecord[]>(pastGames);
  pastGamesRef.current = pastGames;
  const pendingPastGamesRef = useRef<PendingPastGameRecord[]>([]);
  const pendingOutcomesRef = useRef<PendingOutcomeRecord[]>([]);
  const pendingPointClaimsRef = useRef<PendingPointClaim[]>([]);
  const flushingSyncRef = useRef(false);
  const [logs, setLogs] = useState<GameLogItem[]>([]);
  const [muted, setMuted] = useState<boolean>(() => soundFX.isMuted());
  const [rulesOpen, setRulesOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [stampWallet, setStampWallet] = useState<StampWallet | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);
  const [guestLoadoutIds, setGuestLoadoutIds] = useState<string[]>(() => [...FREE_STAMP_IDS]);
  const [profileInitialTab, setProfileInitialTab] = useState<ProfileSubTab>(() => initialProfileTab());
  const [lastMatchReward, setLastMatchReward] = useState<{ matchKey: string; points: number } | null>(null);

  const effectiveComRating = profile?.comRating ?? guestComStats.comRating;

  const profileRef = useRef<UserProfile | null>(null);
  profileRef.current = profile;
  const stampWalletRef = useRef<StampWallet | null>(null);
  stampWalletRef.current = stampWallet;

  const pendingRoomCodeRef = useRef<string | null>(
    parseRoomCodeFromLocation(window.location.pathname, window.location.search),
  );
  const pendingMatchIdRef = useRef<string | null>(parsePendingMatchFromLocation());

  // WebSocket & Online Matchmaking State
  const wsRef = useRef<WebSocket | null>(null);
  const pendingWsQueueRef = useRef<any[]>([]);
  const reconnectWsRef = useRef<(() => void) | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [presenceCount, setPresenceCount] = useState(1);
  const [rankedQueueSize, setRankedQueueSize] = useState(0);
  const [queueStatusText, setQueueStatusText] = useState<string | null>(null);
  const [queueJoinedAt, setQueueJoinedAt] = useState<number | null>(null);
  const [friendLobby, setFriendLobby] = useState<{
    code: string;
    count: number;
    connectedCount?: number;
    host: boolean;
    members?: Array<{ name: string; connected: boolean; host: boolean }>;
  } | null>(null);
  const friendLobbyRef = useRef<{
    code: string;
    count: number;
    connectedCount?: number;
    host: boolean;
    members?: Array<{ name: string; connected: boolean; host: boolean }>;
  } | null>(null);
  friendLobbyRef.current = friendLobby;
  const [resumableMatch, setResumableMatch] = useState<{ matchId: string; mode: 'ranked' | 'friend'; round: number; reconnectToken?: string | null } | null>(null);
  const [onlineSession, setOnlineSession] = useState<OnlineGameSession | null>(null);
  const [rematchState, setRematchState] = useState<RematchPublicView | null>(null);
  // 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）
  const [friendChatGroupId, setFriendChatGroupId] = useState<string | null>(null);
  const [friendChatSelfId, setFriendChatSelfId] = useState<string | null>(null);
  const [friendChatMessages, setFriendChatMessages] = useState<FriendChatMessage[]>([]);
  const friendChatGroupIdRef = useRef<string | null>(null);
  friendChatGroupIdRef.current = friendChatGroupId;
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettingsState | null>(null);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const onlineSessionRef = useRef<OnlineGameSession | null>(null);
  onlineSessionRef.current = onlineSession;
  const [savedComSummary, setSavedComSummary] = useState<ComMatchSaveSummary | null>(null);
  const [activeComSave, setActiveComSave] = useState<ComMatchSavePayload | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has('preview') || !params.has('autostart')) return null;
      const res = loadComMatchSave();
      return res.status === 'valid' ? res.payload : null;
    } catch {
      return null;
    }
  });

  const enqueuePendingWs = useCallback((payload: any) => {
    if (!payload || typeof payload !== 'object') return;
    const q = pendingWsQueueRef.current;
    const singletonTypes = new Set(['join', 'start-now', 'sync-friend-room', 'sync-ranked-queue', 'cancel-queue']);
    if (singletonTypes.has(payload.type)) {
      const idx = q.findIndex(item => item?.type === payload.type);
      if (idx >= 0) q.splice(idx, 1);
    }
    q.push(payload);
    if (q.length > 16) q.shift();
  }, []);

  const clearFriendChat = useCallback(() => {
    friendChatGroupIdRef.current = null;
    setFriendChatGroupId(null);
    setFriendChatSelfId(null);
    setFriendChatMessages([]);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 3500);
    return () => clearTimeout(t);
  }, [toastMsg]);

  // Sync body dataset.state
  useEffect(() => {
    document.body.dataset.state = screen === 'game' ? 'playing' : 'title';
  }, [screen]);

  const refreshSavedComMatch = useCallback((notifyExpiry = false) => {
    const res = loadComMatchSave();
    if (res.status === 'valid') {
      setSavedComSummary(res.summary);
      return res;
    }
    setSavedComSummary(null);
    if (res.status === 'expired' && notifyExpiry) {
      showToast('保存されていたCOM戦は48時間経過のため自動破棄されました（ペナルティなし）');
    } else if (res.status === 'corrupted' && notifyExpiry) {
      showToast('破損していたCOM戦の保存データを初期化しました');
    }
    return res;
  }, [showToast]);

  useEffect(() => {
    refreshSavedComMatch(true);
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === 'nap_com_match_v1') {
        refreshSavedComMatch(false);
      }
    };
    window.addEventListener('storage', onStorage);
    const iv = setInterval(() => {
      refreshSavedComMatch(true);
    }, 30000);
    return () => {
      window.removeEventListener('storage', onStorage);
      clearInterval(iv);
    };
  }, [refreshSavedComMatch]);

  useEffect(() => {
    if (screen === 'hub' || screen === 'title') {
      refreshSavedComMatch(true);
    }
  }, [screen, refreshSavedComMatch]);

  const flushPendingSync = useCallback(async (uid: string, initialProfile?: UserProfile | null) => {
    if (!uid || flushingSyncRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    flushingSyncRef.current = true;
    try {
      let pendingGames = pendingPastGamesRef.current.length > 0
        ? pendingPastGamesRef.current
        : await loadDurablePendingPastGames();
      for (const item of pendingGames.filter(p => p.uid === uid)) {
        try {
          await savePastGameToFirestore(uid, item.rec);
          pendingGames = removePendingPastGame(pendingGames, uid, item.id);
          pendingPastGamesRef.current = pendingGames;
          await saveDurablePendingPastGames(pendingGames);
        } catch {
          break;
        }
      }

      let pendingOutcomes = pendingOutcomesRef.current.length > 0
        ? pendingOutcomesRef.current
        : await loadDurablePendingOutcomes();
      let workingProfile = initialProfile ?? profileRef.current;
      for (const item of pendingOutcomes.filter(p => p.uid === uid)) {
        if (!workingProfile) break;
        try {
          const updated = await recordMatchOutcomeToFirestore(uid, workingProfile, {
            mode: item.mode,
            placement: item.placement,
            delta: item.delta,
          });
          workingProfile = updated;
          setProfile(updated);
          pendingOutcomes = removePendingOutcome(pendingOutcomes, uid, item.matchId);
          pendingOutcomesRef.current = pendingOutcomes;
          await saveDurablePendingOutcomes(pendingOutcomes);
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(
                JSON.stringify({
                  type: 'sync-profile',
                  uid: updated.internalUserId,
                  name: updated.id,
                  rating: updated.rating,
                  cosmetics: stampWalletRef.current
                    ? {
                        victoryMotionId: stampWalletRef.current.equippedVictoryMotionId,
                        bidCutinId: stampWalletRef.current.equippedBidCutinId,
                        deputyRevealId: stampWalletRef.current.equippedDeputyRevealId,
                        roleCardEffectId: stampWalletRef.current.equippedRoleCardEffectId,
                      }
                    : undefined,
                }),
              );
            } catch {}
          }
        } catch {
          break;
        }
      }

      let pendingClaims = pendingPointClaimsRef.current.length > 0
        ? pendingPointClaimsRef.current
        : loadPendingPointClaims();
      for (const claim of pendingClaims.filter(c => c.uid === uid)) {
        try {
          const res = await claimMatchPointsTx(uid, {
            matchKey: claim.matchKey,
            mode: claim.mode,
            myPlacement: claim.myPlacement,
            isGuest: false,
          });
          setStampWallet(res.wallet);
          if (res.grantedPoints > 0) {
            setLastMatchReward({ matchKey: claim.matchKey, points: res.grantedPoints });
          }
          pendingClaims = removePendingPointClaim(pendingClaims, uid, claim.matchKey);
          pendingPointClaimsRef.current = pendingClaims;
          savePendingPointClaims(pendingClaims);
        } catch {
          break;
        }
      }
    } finally {
      flushingSyncRef.current = false;
    }
  }, []);

  // Hydrate durable IndexedDB stats & match history on mount
  useEffect(() => {
    let cancelled = false;
    pendingPointClaimsRef.current = loadPendingPointClaims();
    void Promise.all([
      loadDurablePastGames(),
      loadDurableGuestComStats(),
      loadDurablePendingPastGames(),
      loadDurablePendingOutcomes(),
    ]).then(([durableGames, durableStats, pendingGames, pendingOutcomes]) => {
      if (cancelled) return;
      pendingPastGamesRef.current = pendingGames;
      pendingOutcomesRef.current = pendingOutcomes;
      if (durableGames.length > 0) {
        setPastGames(prev => {
          const merged = mergePastGames(durableGames, prev, MAX_PAST_GAMES);
          pastGamesRef.current = merged;
          void saveDurablePastGames(merged);
          return merged;
        });
      }
      setGuestComStats(prev => (durableStats.comGames > prev.comGames ? durableStats : prev));
      const curProf = profileRef.current;
      if (curProf?.internalUserId) {
        void flushPendingSync(curProf.internalUserId, curProf);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [flushPendingSync]);

  // Global navigator.onLine & visibility sync + cloud retry flush
  useEffect(() => {
    const syncOnline = () => {
      const onlineNow = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
      setIsOnline(onlineNow);
      if (onlineNow) {
        reconnectWsRef.current?.();
        const curProf = profileRef.current;
        if (curProf?.internalUserId) {
          void flushPendingSync(curProf.internalUserId, curProf);
        }
      }
    };
    const handleVisibilitySync = () => {
      if (document.visibilityState === 'visible') {
        const curProf = profileRef.current;
        if (curProf?.internalUserId) {
          void flushPendingSync(curProf.internalUserId, curProf);
        }
      }
    };
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    document.addEventListener('visibilitychange', handleVisibilitySync);
    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
      document.removeEventListener('visibilitychange', handleVisibilitySync);
    };
  }, [flushPendingSync]);

  // Firebase Auth state subscription + cloud profile & past games sync
  useEffect(() => {
    let cancelled = false;
    const unsub = subscribeAuthState(async user => {
      if (cancelled) return;
      if (!user) {
        setProfile(null);
        setStampWallet(null);
        setLastMatchReward(null);
        pendingPointClaimsRef.current = [];
        savePendingPointClaims([]);
        setNotificationSettings(null);
        setAuthLoading(false);
        return;
      }
      try {
        const loaded = await ensureUserProfile(user);
        if (cancelled) return;
        setProfile(loaded);
        void ensureStampWallet(user.uid)
          .then(w => {
            if (!cancelled) setStampWallet(w);
          })
          .catch(() => {});
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(
              JSON.stringify({
                type: 'sync-profile',
                uid: loaded.internalUserId,
                name: loaded.id,
                rating: loaded.rating,
              }),
            );
          } catch {}
        }
        void registerPlayerForNotifications(loaded.id)
          .then(settings => {
            if (!cancelled && settings) setNotificationSettings(settings);
          })
          .catch(() => {});

        await flushPendingSync(user.uid, loaded);

        try {
          const [cloudGames, durableLocal] = await Promise.all([
            fetchUserPastGames(user.uid),
            loadDurablePastGames(),
          ]);
          if (cancelled) return;
          const localCombined = mergePastGames(durableLocal, pastGamesRef.current, MAX_PAST_GAMES);
          const merged = mergePastGames(cloudGames, localCombined, MAX_PAST_GAMES);
          pastGamesRef.current = merged;
          setPastGames(merged);
          await saveDurablePastGames(merged);

          const toBackfill = computeUnuploadedPastGames(merged, cloudGames, user.uid);
          for (const rec of toBackfill) {
            try {
              await savePastGameToFirestore(user.uid, rec);
            } catch {
              pendingPastGamesRef.current = enqueuePendingPastGame(pendingPastGamesRef.current, {
                id: rec.id,
                uid: user.uid,
                rec: { ...rec, ownerUid: rec.ownerUid || user.uid },
                createdAt: Date.now(),
              });
              await saveDurablePendingPastGames(pendingPastGamesRef.current);
              break;
            }
          }
        } catch {}
      } catch {
        if (!cancelled) {
          showToast('アカウント情報の同期に失敗しました。');
        }
      } finally {
        if (!cancelled) setAuthLoading(false);
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [flushPendingSync, showToast]);

  // Load AI top weights on mount & blend with locally learned COM weights
  useEffect(() => {
    fetch(apiUrl('/api/ai/top-strategy'))
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data?.weights) {
          setAiWeights(prev => {
            const merged = normalizeBotStrategy(blendStrategyWeights(prev, data.weights, 0.45));
            saveLocalLearnedWeights(merged);
            return merged;
          });
        }
      })
      .catch(() => {});
  }, []);

  // Silent internal COM self-learning after each completed COM round
  const handleComRoundLearned = useCallback((sample: RoundLearningSample) => {
    setAiWeights(prev => {
      const next = normalizeBotStrategy(evolveWeightsFromRound(prev, sample));
      saveLocalLearnedWeights(next);
      return next;
    });
    fetch(apiUrl('/api/ai/learn-round'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
    }).catch(() => {});
  }, []);

  // WebSocket Connection Lifecycle
  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const clearPongTimeout = () => {
      if (pongTimeoutTimer) {
        clearTimeout(pongTimeoutTimer);
        pongTimeoutTimer = null;
      }
    };

    const clearPing = () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      clearPongTimeout();
    };

    const probeSocket = (ws: WebSocket, timeoutMs = 5000) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      clearPongTimeout();
      pongTimeoutTimer = setTimeout(() => {
        pongTimeoutTimer = null;
        if (wsRef.current === ws && !closedByUnmount) {
          try { ws.close(); } catch {}
        }
      }, timeoutMs);
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        clearPongTimeout();
        try { ws.close(); } catch {}
      }
    };

    const connect = () => {
      if (closedByUnmount) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
        return;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl());
      } catch {
        setWsConnected(false);
        const delay = Math.min(5000, 600 * Math.pow(1.6, attempt++));
        reconnectTimer = setTimeout(connect, delay);
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
        clearPing();
        pingTimer = setInterval(() => {
          probeSocket(ws, 5000);
        }, 15000);

        // Attempt automatic rejoin if player refreshed or reconnected mid-match
        const currentSession = onlineSessionRef.current;
        const saved = loadSavedActiveMatch();
        const curProfile = profileRef.current;
        const uid = curProfile?.internalUserId || saved?.uid || null;
        if (currentSession && currentSession.state?.phase !== 'result') {
          try {
            ws.send(
              JSON.stringify({
                type: 'rejoin-match',
                matchId: currentSession.matchId,
                reconnectToken: currentSession.reconnectToken || saved?.reconnectToken || null,
                uid,
                clientId: clientIdRef.current,
              }),
            );
          } catch {}
        } else if (saved) {
          try {
            ws.send(
              JSON.stringify({
                type: 'rejoin-match',
                matchId: saved.matchId,
                reconnectToken: saved.reconnectToken || null,
                uid,
                clientId: clientIdRef.current,
              }),
            );
          } catch {}
        } else {
          if (curProfile?.internalUserId) {
            try {
              ws.send(
                JSON.stringify({
                  type: 'sync-ranked-queue',
                  uid: curProfile.internalUserId,
                  clientId: clientIdRef.current,
                }),
              );
            } catch {}
          }
          const curWallet = stampWalletRef.current;
          const cosmeticsPayload = curWallet
            ? {
                victoryMotionId: curWallet.equippedVictoryMotionId,
                bidCutinId: curWallet.equippedBidCutinId,
                deputyRevealId: curWallet.equippedDeputyRevealId,
                roleCardEffectId: curWallet.equippedRoleCardEffectId,
              }
            : undefined;
          const curLobby = friendLobbyRef.current;
          try {
            ws.send(
              JSON.stringify({
                type: 'sync-friend-room',
                code: curLobby?.code || null,
                uid: curProfile?.internalUserId || null,
                clientId: clientIdRef.current,
                name: curProfile?.id || 'ゲスト',
                rating: curProfile?.rating || 1000,
                cosmetics: cosmeticsPayload,
              }),
            );
          } catch {}
        }

        if (pendingWsQueueRef.current.length > 0 && ws.readyState === WebSocket.OPEN) {
          const queued = pendingWsQueueRef.current.splice(0);
          for (const item of queued) {
            try {
              ws.send(JSON.stringify(item));
            } catch {}
          }
        }
      };

      ws.onmessage = ev => {
        clearPongTimeout();
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }

        if (msg.type === 'pong' || msg.type === 'connected') {
          return;
        }
        if (msg.type === 'presence') {
          setPresenceCount(Number(msg.count) || 1);
          setRankedQueueSize(Number(msg.rankedQueue) || 0);
        } else if (msg.type === 'lobby') {
          setQueueStatusText(String(msg.text || '対戦相手を検索中...'));
          const serverJoinedAt = typeof msg.joinedAt === 'number' && msg.joinedAt > 0 ? msg.joinedAt : null;
          setQueueJoinedAt(prev => serverJoinedAt ?? prev ?? Date.now());
          if (typeof msg.queueCount === 'number') setRankedQueueSize(msg.queueCount);
          setFriendLobby(null);
          clearFriendChat();
        } else if (msg.type === 'friend-lobby') {
          setFriendLobby({
            code: String(msg.code),
            count: Number(msg.count) || 1,
            connectedCount: typeof msg.connectedCount === 'number' ? msg.connectedCount : Number(msg.count) || 1,
            host: Boolean(msg.host),
            members: Array.isArray(msg.members)
              ? msg.members.map((m: any) => ({
                  name: String(m?.name || 'ゲスト'),
                  connected: Boolean(m?.connected),
                  host: Boolean(m?.host),
                }))
              : undefined,
          });
          setQueueStatusText(null);
          setQueueJoinedAt(null);
        } else if (msg.type === 'queue-cancelled') {
          setQueueStatusText(null);
          setQueueJoinedAt(null);
          setFriendLobby(null);
          clearFriendChat();
        } else if (msg.type === 'active-match-available') {
          setResumableMatch({
            matchId: String(msg.matchId),
            mode: msg.mode === 'ranked' ? 'ranked' : 'friend',
            round: Number(msg.round) || 1,
            reconnectToken: msg.reconnectToken || null,
          });
        } else if (msg.type === 'rejoin-unavailable') {
          saveActiveMatch(null);
          setResumableMatch(null);
        } else if (msg.type === 'rematch-state') {
          setRematchState(msg.rematch || null);
          if (!msg.rematch || msg.rematch.mode !== 'friend') {
            clearFriendChat();
          }
        } else if (msg.type === 'rematch-cleared') {
          setRematchState(null);
          clearFriendChat();
        } else if (msg.type === 'friend-chat-history') {
          if (typeof msg.groupId === 'string' && msg.groupId) {
            const nextGroupId = msg.groupId;
            const incoming = Array.isArray(msg.messages) ? (msg.messages as FriendChatMessage[]) : [];
            setFriendChatSelfId(typeof msg.selfId === 'string' ? msg.selfId : null);
            if (friendChatGroupIdRef.current === nextGroupId) {
              setFriendChatMessages(prev => mergeFriendChatMessages(prev, incoming));
            } else {
              friendChatGroupIdRef.current = nextGroupId;
              setFriendChatGroupId(nextGroupId);
              setFriendChatMessages(mergeFriendChatMessages([], incoming));
            }
          }
        } else if (msg.type === 'friend-chat-message') {
          if (typeof msg.groupId === 'string' && msg.message && typeof msg.message.id === 'number') {
            if (!friendChatGroupIdRef.current || friendChatGroupIdRef.current === msg.groupId) {
              if (!friendChatGroupIdRef.current) {
                friendChatGroupIdRef.current = msg.groupId;
                setFriendChatGroupId(msg.groupId);
              }
              setFriendChatMessages(prev =>
                mergeFriendChatMessages(prev, [msg.message as FriendChatMessage]),
              );
            }
          }
        } else if (msg.type === 'matched') {
          setQueueStatusText(null);
          setQueueJoinedAt(null);
          setFriendLobby(null);
          setResumableMatch(null);
          setRematchState(null);
          const modeVal: 'ranked' | 'friend' = msg.mode === 'ranked' ? 'ranked' : 'friend';
          if (modeVal !== 'friend') {
            clearFriendChat();
          }
          if (!msg.rejoined) {
            setLogs([]);
            soundFX.playMatchFound();
            showLocalMatchFoundNotification(modeVal === 'ranked' ? 'レート戦' : '友人戦');
          } else {
            showToast('進行中の対局に復帰しました');
          }
          const tokenVal = typeof msg.reconnectToken === 'string' ? msg.reconnectToken : null;
          saveActiveMatch({
            matchId: String(msg.matchId),
            mode: modeVal,
            reconnectToken: tokenVal,
            uid: profileRef.current?.internalUserId || null,
          });
          setOnlineSession({
            matchId: String(msg.matchId),
            mode: modeVal,
            code: msg.code || null,
            mySeat: Number(msg.seat) || 0,
            reconnectToken: tokenVal,
            state: null,
            privateHand: [],
            privateLegal: [],
          });
          setGameMode('online');
          setScreen('game');
        } else if (msg.type === 'game-state') {
          if (msg.state?.phase === 'result') {
            saveActiveMatch(null);
          }
          setOnlineSession(prev => {
            if (!prev) return prev;
            return {
              ...prev,
              mySeat: typeof msg.you === 'number' ? msg.you : prev.mySeat,
              state: msg.state,
            };
          });
        } else if (msg.type === 'private-hand') {
          setOnlineSession(prev => {
            if (!prev) return prev;
            return {
              ...prev,
              privateHand: Array.isArray(msg.hand) ? msg.hand : [],
              privateLegal: Array.isArray(msg.legal) ? msg.legal : [],
            };
          });
        } else if (msg.type === 'game-stamp') {
          window.dispatchEvent(new CustomEvent('nap-ws-stamp', { detail: msg }));
        } else if (msg.type === 'room-error') {
          showToast(String(msg.message || '通信エラーが発生しました'));
        }
      };

      ws.onclose = () => {
        clearPing();
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        setWsConnected(false);
        if (!closedByUnmount) {
          const delay = Math.min(5000, 600 * Math.pow(1.6, attempt++));
          reconnectTimer = setTimeout(connect, delay);
        }
      };
    };

    const reconnectNow = () => {
      if (closedByUnmount) return;
      const cur = wsRef.current;
      if (!cur || cur.readyState === WebSocket.CLOSED || cur.readyState === WebSocket.CLOSING) {
        attempt = 0;
        connect();
      } else if (cur.readyState === WebSocket.OPEN) {
        probeSocket(cur, 2500);
      }
    };

    reconnectWsRef.current = reconnectNow;
    const handleOnline = () => reconnectNow();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') reconnectNow();
    };
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    connect();
    return () => {
      closedByUnmount = true;
      reconnectWsRef.current = null;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearPing();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [clearFriendChat, showToast]);

  // Auto-join friend room if opened via ?room=CODE invite URL
  useEffect(() => {
    if (!wsConnected || authLoading || !pendingRoomCodeRef.current) return;
    const code = pendingRoomCodeRef.current;
    pendingRoomCodeRef.current = null;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const p = profileRef.current;
      ws.send(
        JSON.stringify({
          type: 'join',
          mode: 'friend',
          intent: 'join',
          code,
          uid: p?.internalUserId || null,
          clientId: clientIdRef.current,
          name: p?.id || 'ゲスト',
          rating: p?.rating || 1000,
        }),
      );
      try {
        window.history.replaceState({}, '', '/');
      } catch {}
    }
  }, [wsConnected, authLoading]);

  // Sync persistent ranked queue or auto-rejoin match opened via Push Notification
  useEffect(() => {
    if (!wsConnected || authLoading || !profile?.internalUserId || onlineSessionRef.current) return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (pendingMatchIdRef.current) {
      const targetMatchId = pendingMatchIdRef.current;
      pendingMatchIdRef.current = null;
      try {
        ws.send(
          JSON.stringify({
            type: 'rejoin-match',
            matchId: targetMatchId,
            uid: profile.internalUserId,
            clientId: clientIdRef.current,
          }),
        );
        window.history.replaceState({}, '', '/');
      } catch {}
      return;
    }

    try {
      ws.send(
        JSON.stringify({
          type: 'sync-ranked-queue',
          uid: profile.internalUserId,
          clientId: clientIdRef.current,
        }),
      );
    } catch {}
  }, [wsConnected, authLoading, profile?.internalUserId]);

  // Listen for Service Worker push notification tap messages
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'nap-push-opened') return;
      const targetUrl = typeof event.data?.url === 'string' ? event.data.url : '';
      const matchParam = targetUrl.match(/[?&]match=([A-Za-z0-9_-]{4,32})/)?.[1] || null;
      if (matchParam) {
        pendingMatchIdRef.current = matchParam;
      }
      reconnectWsRef.current?.();
      const ws = wsRef.current;
      const uid = profileRef.current?.internalUserId;
      if (ws && ws.readyState === WebSocket.OPEN && uid) {
        if (matchParam) {
          pendingMatchIdRef.current = null;
          ws.send(JSON.stringify({ type: 'rejoin-match', matchId: matchParam, uid }));
        } else {
          ws.send(JSON.stringify({ type: 'sync-ranked-queue', uid }));
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, []);

  // Bridge GameTable actions & stamps -> WebSocket
  useEffect(() => {
    const handler = (e: Event) => {
      const action = (e as CustomEvent).detail;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'game', action }));
      } else {
        enqueuePendingWs({ type: 'game', action });
        reconnectWsRef.current?.();
      }
    };
    const stampHandler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (typeof detail === 'string') {
        ws.send(JSON.stringify({ type: 'game-stamp', text: detail }));
      } else if (detail && typeof detail === 'object') {
        ws.send(
          JSON.stringify({
            type: 'game-stamp',
            stampId: typeof detail.stampId === 'string' ? detail.stampId : undefined,
            text: typeof detail.text === 'string' ? detail.text : undefined,
          }),
        );
      }
    };
    window.addEventListener('nap-ws-action', handler);
    window.addEventListener('nap-ws-stamp-send', stampHandler);
    return () => {
      window.removeEventListener('nap-ws-action', handler);
      window.removeEventListener('nap-ws-stamp-send', stampHandler);
    };
  }, [enqueuePendingWs]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!wsConnected || !ws || ws.readyState !== WebSocket.OPEN || !profile?.internalUserId) return;
    try {
      ws.send(
        JSON.stringify({
          type: 'sync-profile',
          uid: profile.internalUserId,
          name: profile.id,
          rating: profile.rating,
          cosmetics: stampWallet
            ? {
                victoryMotionId: stampWallet.equippedVictoryMotionId,
                bidCutinId: stampWallet.equippedBidCutinId,
                deputyRevealId: stampWallet.equippedDeputyRevealId,
                roleCardEffectId: stampWallet.equippedRoleCardEffectId,
              }
            : undefined,
        }),
      );
    } catch {}
  }, [
    wsConnected,
    profile?.internalUserId,
    profile?.id,
    profile?.rating,
    stampWallet?.equippedVictoryMotionId,
    stampWallet?.equippedBidCutinId,
    stampWallet?.equippedDeputyRevealId,
    stampWallet?.equippedRoleCardEffectId,
  ]);

  const sendWs = (payload: any): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      if (
        payload?.type === 'join' ||
        payload?.type === 'start-now' ||
        payload?.type === 'game' ||
        payload?.type === 'rejoin-match'
      ) {
        enqueuePendingWs(payload);
        showToast('サーバーへ接続中です。接続完了後に自動で実行します...');
      } else {
        showToast('サーバーと再接続中です。少しお待ちください。');
      }
      reconnectWsRef.current?.();
      return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
  };

  const handleToggleMute = () => {
    const next = !muted;
    soundFX.setMuted(next);
    setMuted(next);
  };

  const handleStartCom = () => {
    const existing = refreshSavedComMatch(true);
    if (existing.status === 'valid') {
      showToast('保存中のCOM戦があります。「続きから再開」から再開してください');
      return;
    }
    if (queueStatusText || friendLobby) {
      sendWs({ type: 'cancel-queue', uid: profile?.internalUserId || null });
      setQueueStatusText(null);
      setQueueJoinedAt(null);
      setFriendLobby(null);
    }
    clearFriendChat();
    setActiveComSave(null);
    setLogs([]);
    setOnlineSession(null);
    setGameMode('com');
    setScreen('game');
  };

  const handleResumeCom = () => {
    const existing = refreshSavedComMatch(true);
    if (existing.status !== 'valid') {
      return;
    }
    if (queueStatusText || friendLobby) {
      sendWs({ type: 'cancel-queue', uid: profile?.internalUserId || null });
      setQueueStatusText(null);
      setQueueJoinedAt(null);
      setFriendLobby(null);
    }
    clearFriendChat();
    setActiveComSave(existing.payload);
    setLogs([]);
    setOnlineSession(null);
    setGameMode('com');
    setScreen('game');
  };

  const currentCosmeticsPayload = () =>
    stampWalletRef.current
      ? {
          victoryMotionId: stampWalletRef.current.equippedVictoryMotionId,
          bidCutinId: stampWalletRef.current.equippedBidCutinId,
          deputyRevealId: stampWalletRef.current.equippedDeputyRevealId,
          roleCardEffectId: stampWalletRef.current.equippedRoleCardEffectId,
        }
      : undefined;

  const handleJoinRanked = () => {
    if (!profile) {
      setScreen('profile');
      return;
    }
    sendWs({
      type: 'join',
      mode: 'ranked',
      uid: profile.internalUserId,
      clientId,
      name: profile.id,
      rating: profile.rating,
      cosmetics: currentCosmeticsPayload(),
    });
  };

  const handleCreateFriend = (code: string) => {
    const normalized = normalizeRoomCode(code);
    sendWs({
      type: 'join',
      mode: 'friend',
      intent: 'create',
      code: normalized || undefined,
      uid: profile?.internalUserId || null,
      clientId,
      name: profile?.id || 'ゲスト',
      rating: profile?.rating || 1000,
      cosmetics: currentCosmeticsPayload(),
    });
  };

  const handleJoinFriend = (code: string) => {
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      showToast('参加する部屋の合言葉を入力してください');
      return;
    }
    sendWs({
      type: 'join',
      mode: 'friend',
      intent: 'join',
      code: normalized,
      uid: profile?.internalUserId || null,
      clientId,
      name: profile?.id || 'ゲスト',
      rating: profile?.rating || 1000,
      cosmetics: currentCosmeticsPayload(),
    });
  };

  const handleStartFriendNow = () => {
    sendWs({ type: 'start-now' });
  };

  const handleCancelQueueOrRoom = () => {
    sendWs({ type: 'cancel-queue', uid: profile?.internalUserId || null });
    setQueueStatusText(null);
    setQueueJoinedAt(null);
    setFriendLobby(null);
    clearFriendChat();
  };

  // 友人戦限定チャット送信（切断中はキューに積まない）
  const handleSendFriendChat = useCallback((rawText: string): boolean => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const normalized = normalizeFriendChatText(rawText);
    if (!normalized.ok) return false;
    try {
      ws.send(JSON.stringify({ type: 'friend-chat', text: normalized.text }));
      return true;
    } catch {
      return false;
    }
  }, []);

  const handleEnablePush = async () => {
    if (!profile) {
      setScreen('profile');
      return;
    }
    setNotificationBusy(true);
    try {
      const res = await subscribeToWebPush(profile.id);
      if (res.ok && res.settings) {
        setNotificationSettings(res.settings);
        showToast('5人集合プッシュ通知をONにしました');
      } else {
        showToast(res.reason || 'プッシュ通知の設定に失敗しました');
      }
    } catch {
      showToast('プッシュ通知の登録中にエラーが発生しました');
    } finally {
      setNotificationBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setNotificationBusy(true);
    try {
      const next = await unsubscribeFromWebPush();
      if (next) setNotificationSettings(next);
      showToast('プッシュ通知をOFFにしました');
    } finally {
      setNotificationBusy(false);
    }
  };

  const handleToggleEmailNotify = async (enabled: boolean) => {
    if (!profile) return;
    setNotificationBusy(true);
    try {
      const next = await updateEmailNotificationPreference(enabled);
      if (next) {
        setNotificationSettings(next);
        showToast(enabled ? 'レート戦参加メール通知をONにしました' : 'レート戦参加メール通知をOFFにしました');
      } else {
        showToast('メール通知設定の更新に失敗しました');
      }
    } finally {
      setNotificationBusy(false);
    }
  };

  const handleTestPush = async () => {
    setNotificationBusy(true);
    try {
      const res = await sendTestPushNotification();
      if (res.ok) {
        showToast('テスト通知を送信しました');
      } else {
        showToast(res.error || 'テスト通知の送信に失敗しました');
      }
    } finally {
      setNotificationBusy(false);
    }
  };



  const handleAddLog = useCallback((round: number, text: string) => {
    setLogs(prev => [
      ...prev.slice(-199),
      { id: `${Date.now()}-${Math.random()}`, round, text, ts: Date.now() },
    ]);
  }, []);

  const handleSavePastGame = useCallback((rec: PastGameRecord) => {
    const currentProfile = profileRef.current;
    const uid = currentProfile?.internalUserId || '';
    const enrichedRec: PastGameRecord = uid ? { ...rec, ownerUid: rec.ownerUid || uid } : rec;

    setPastGames(prev => {
      const next = mergePastGames([enrichedRec], prev, MAX_PAST_GAMES);
      pastGamesRef.current = next;
      void saveDurablePastGames(next);
      return next;
    });

    if (uid) {
      pendingPastGamesRef.current = enqueuePendingPastGame(pendingPastGamesRef.current, {
        id: enrichedRec.id,
        uid,
        rec: enrichedRec,
        createdAt: Date.now(),
      });
      void saveDurablePendingPastGames(pendingPastGamesRef.current);

      if (enrichedRec.mode === 'com' || enrichedRec.mode === 'ranked') {
        pendingOutcomesRef.current = enqueuePendingOutcome(pendingOutcomesRef.current, {
          matchId: enrichedRec.id,
          uid,
          mode: enrichedRec.mode,
          placement: enrichedRec.myPlacement,
          delta: enrichedRec.ratingDelta,
          createdAt: Date.now(),
          ...(enrichedRec.mode === 'com' ? { comRatingSeason: COM_RATING_SEASON } : {}),
        });
        void saveDurablePendingOutcomes(pendingOutcomesRef.current);
      }

      void flushPendingSync(uid, currentProfile);

      if (!enrichedRec.id.startsWith('com-abandon-')) {
        const expectedReward = computeMatchPointReward({
          mode: enrichedRec.mode,
          myPlacement: enrichedRec.myPlacement,
          isGuest: false,
        });
        if (expectedReward > 0) {
          void claimMatchPointsTx(uid, {
            matchKey: enrichedRec.id,
            mode: enrichedRec.mode,
            myPlacement: enrichedRec.myPlacement,
            isGuest: false,
          })
            .then(res => {
              setStampWallet(res.wallet);
              pendingPointClaimsRef.current = removePendingPointClaim(
                pendingPointClaimsRef.current,
                uid,
                enrichedRec.id,
              );
              savePendingPointClaims(pendingPointClaimsRef.current);
              if (res.grantedPoints > 0) {
                setLastMatchReward({ matchKey: enrichedRec.id, points: res.grantedPoints });
                showToast(`+${res.grantedPoints}ポイント`);
              }
            })
            .catch(() => {
              pendingPointClaimsRef.current = enqueuePendingPointClaim(pendingPointClaimsRef.current, {
                uid,
                matchKey: enrichedRec.id,
                mode: enrichedRec.mode,
                myPlacement: enrichedRec.myPlacement,
                createdAt: Date.now(),
              });
              savePendingPointClaims(pendingPointClaimsRef.current);
              showToast('ポイント付与の通信に失敗しました（接続復帰後に再試行します）');
            });
        }
      }
    } else if (enrichedRec.mode === 'com') {
      setGuestComStats(prev => {
        const next = applyGuestComOutcome(prev, {
          placement: enrichedRec.myPlacement,
          delta: enrichedRec.ratingDelta,
        });
        void saveDurableGuestComStats(next);
        return next;
      });
    }

    if (enrichedRec.mode === 'com' && enrichedRec.id.startsWith('com-abandon-')) {
      showToast(`COM戦を途中退出しました（COMレート ${enrichedRec.ratingDelta}R）`);
    }
  }, [flushPendingSync, showToast]);

  const handleImportPastGames = useCallback((imported: PastGameRecord[]) => {
    if (!imported.length) return;
    const currentProfile = profileRef.current;
    const uid = currentProfile?.internalUserId || '';
    const existingIds = new Set(pastGamesRef.current.map(g => g.id));
    const tagged = uid
      ? imported.map(g => (g.ownerUid ? g : { ...g, ownerUid: uid }))
      : imported;
    const addedCount = tagged.filter(g => !existingIds.has(g.id)).length;

    setPastGames(prev => {
      const next = mergePastGames(tagged, prev, MAX_PAST_GAMES);
      pastGamesRef.current = next;
      void saveDurablePastGames(next);
      return next;
    });

    if (uid) {
      for (const rec of tagged) {
        if (!existingIds.has(rec.id)) {
          pendingPastGamesRef.current = enqueuePendingPastGame(pendingPastGamesRef.current, {
            id: rec.id,
            uid,
            rec,
            createdAt: Date.now(),
          });
        }
      }
      void saveDurablePendingPastGames(pendingPastGamesRef.current).then(() => {
        void flushPendingSync(uid, currentProfile);
      });
    }

    showToast(
      addedCount > 0
        ? `戦績データを ${addedCount} 件読み込みました`
        : `戦績データを ${tagged.length} 件同期しました`,
    );
  }, [flushPendingSync, showToast]);

  const handleResumeActiveMatch = () => {
    if (!resumableMatch) return;
    sendWs({
      type: 'rejoin-match',
      matchId: resumableMatch.matchId,
      reconnectToken: resumableMatch.reconnectToken || null,
      uid: profile?.internalUserId || null,
      clientId,
    });
  };

  const handlePauseFriendGame = () => {
    if (gameMode === 'online' && onlineSession?.mode === 'friend') {
      const saved = {
        matchId: onlineSession.matchId,
        mode: 'friend' as const,
        round: Number(onlineSession.state?.round) || 1,
        reconnectToken: onlineSession.reconnectToken || null,
      };
      saveActiveMatch(saved);
      setResumableMatch(saved);
      sendWs({ type: 'pause-match' });
      clearFriendChat();
      setOnlineSession(null);
      showToast('一時離脱しました。復帰するまで卓は待機しています');
    }
    setScreen('hub');
  };

  const handlePauseComGame = () => {
    setActiveComSave(null);
    refreshSavedComMatch(false);
    showToast('COM戦を一時保存しました（48時間以内に続きから再開できます）');
    setScreen('hub');
  };

  const handleLeaveGame = () => {
    if (gameMode === 'online') {
      saveActiveMatch(null);
      setResumableMatch(null);
      sendWs({ type: 'leave-room' });
      sendWs({ type: 'rematch-leave' });
      setRematchState(null);
      clearFriendChat();
      setOnlineSession(null);
    } else {
      setActiveComSave(null);
      clearComMatchSave();
      refreshSavedComMatch(false);
    }
    setScreen('hub');
  };

  // Instant return to lobby after match completion while keeping same-member rematch group alive
  const handleReturnLobbyFromResult = () => {
    if (gameMode === 'online') {
      saveActiveMatch(null);
      setResumableMatch(null);
      sendWs({ type: 'rematch-return-lobby' });
      setOnlineSession(null);
    } else {
      setActiveComSave(null);
      refreshSavedComMatch(false);
    }
    setScreen('hub');
  };

  const handleToggleRematchReady = (ready: boolean) => {
    sendWs({ type: 'rematch-ready', ready });
  };

  const handleRematchStartNow = () => {
    sendWs({ type: 'rematch-start-now' });
  };

  const handleLeaveRematchGroup = () => {
    sendWs({ type: 'rematch-leave' });
    setRematchState(null);
    clearFriendChat();
  };

  const handleRequeueRanked = () => {
    saveActiveMatch(null);
    setResumableMatch(null);
    if (gameMode === 'online') {
      sendWs({ type: 'leave-room' });
      sendWs({ type: 'rematch-leave' });
      setRematchState(null);
      clearFriendChat();
      setOnlineSession(null);
    }
    setScreen('hub');
    if (profile) {
      sendWs({
        type: 'join',
        mode: 'ranked',
        uid: profile.internalUserId,
        clientId,
        name: profile.id,
        rating: profile.rating,
      });
    } else {
      setScreen('profile');
    }
  };

  const isLoadoutLocked = Boolean(savedComSummary || resumableMatch || screen === 'game');

  const openProfileTab = (tab: ProfileSubTab = 'account') => {
    setProfileInitialTab(tab);
    setScreen('profile');
  };

  const handleUpdateLoadout = async (nextIds: string[]) => {
    if (isLoadoutLocked) {
      showToast('対局中または保存中のCOM戦があるため変更できません');
      return;
    }
    const uid = profileRef.current?.internalUserId;
    if (!uid) {
      const guestBase: StampWallet = {
        ...createInitialStampWallet('guest'),
        stampLoadoutIds: guestLoadoutIds,
      };
      const res = updateStampLoadout(guestBase, nextIds, { isMatchActive: false });
      if (!res.ok) {
        showToast('使用枠を更新できませんでした');
        return;
      }
      setGuestLoadoutIds(res.nextWallet.stampLoadoutIds);
      return;
    }
    setWalletBusy(true);
    try {
      const updated = await updateStampLoadoutTx(uid, nextIds, isLoadoutLocked);
      setStampWallet(updated);
    } catch {
      showToast('使用枠の保存に失敗しました');
    } finally {
      setWalletBusy(false);
    }
  };

  const handlePullGacha = async (): Promise<GachaCatalogItem | null> => {
    const uid = profileRef.current?.internalUserId;
    if (!uid) {
      showToast('ガチャにはGoogleログインが必要です');
      return null;
    }
    setWalletBusy(true);
    try {
      const res = await pullGachaTx(uid);
      setStampWallet(res.wallet);
      return res.drawnItem;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('insufficient_points')) {
        showToast('ポイントが不足しています（1回100pt必要）');
      } else if (msg.includes('pool_exhausted')) {
        showToast('全景品をコンプリート済みです！');
      } else {
        showToast('ガチャ実行に失敗しました');
      }
      return null;
    } finally {
      setWalletBusy(false);
    }
  };

  const handleEquipCosmetic = async (slot: CosmeticSlot, itemId: string | null) => {
    const uid = profileRef.current?.internalUserId;
    if (!uid) {
      showToast('装備変更にはGoogleログインが必要です');
      return;
    }
    setWalletBusy(true);
    try {
      const updated = await equipCosmeticTx(uid, slot, itemId);
      setStampWallet(updated);
      showToast(itemId ? '装備を変更しました' : '標準表示に戻しました');
    } catch {
      showToast('装備変更に失敗しました');
    } finally {
      setWalletBusy(false);
    }
  };

  const activeLoadoutIds = profile ? (stampWallet?.stampLoadoutIds ?? [...FREE_STAMP_IDS]) : guestLoadoutIds;

  return (
    <CardSkinProvider
      surfaceId={profile ? (stampWallet?.equippedCardSurfaceId ?? null) : null}
      backId={profile ? (stampWallet?.equippedCardBackId ?? null) : null}
    >
      <div className="min-h-[100dvh] text-[#f3f5ef] relative">
        {toastMsg && (
          <div
            role="status"
            data-testid="global-toast"
            className="fixed top-[calc(1rem+var(--safe-top))] left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem-var(--safe-left)-var(--safe-right))] px-4 py-2.5 rounded-lg border border-[#e1bc70]/50 bg-[#0b231c] text-xs font-semibold text-[#f4d78e] shadow-xl"
          >
            {toastMsg}
          </div>
        )}

        {screen === 'title' && (
          <TitleScreen
            profile={profile}
            muted={muted}
            onStart={() => setScreen('hub')}
            onToggleMute={handleToggleMute}
            onOpenProfile={() => openProfileTab('account')}
          />
        )}

        {(screen === 'hub' || screen === 'extra') && (
          <ModeHub
            mode={screen}
            profile={profile}
            wallet={stampWallet}
            comRating={effectiveComRating}
            isOnline={isOnline}
            wsConnected={wsConnected}
            presenceCount={presenceCount}
            rankedQueueSize={rankedQueueSize}
            queueStatusText={queueStatusText}
            queueJoinedAt={queueJoinedAt}
            friendLobby={friendLobby}
            resumableMatch={resumableMatch}
            savedComMatch={savedComSummary}
            rematchState={rematchState}
            muted={muted}
            notificationSettings={notificationSettings}
            notificationBusy={notificationBusy}
            onEnablePush={handleEnablePush}
            onToggleMute={handleToggleMute}
            onOpenRules={() => setRulesOpen(true)}
            onNavigate={sc => {
              if (sc === 'profile') setProfileInitialTab('account');
              setScreen(sc);
            }}
            onOpenGacha={() => setScreen('gacha')}
            onStartCom={handleStartCom}
            onResumeCom={handleResumeCom}
            onJoinRanked={handleJoinRanked}
            onCreateFriend={handleCreateFriend}
            onJoinFriend={handleJoinFriend}
            onStartFriendNow={handleStartFriendNow}
            onResumeActiveMatch={handleResumeActiveMatch}
            onToggleRematchReady={handleToggleRematchReady}
            onRematchStartNow={handleRematchStartNow}
            onLeaveRematchGroup={handleLeaveRematchGroup}
            onCancelQueueOrRoom={handleCancelQueueOrRoom}
            friendChatMessages={friendChatMessages}
            friendChatSelfId={friendChatSelfId}
            onSendFriendChat={handleSendFriendChat}
          />
        )}

        {screen === 'game' && (
          <GameTable
            mode={gameMode}
            profile={profile}
            comRating={effectiveComRating}
            isOnline={isOnline}
            wsConnected={wsConnected}
            onlineSession={onlineSession}
            initialComSave={activeComSave}
            rematchState={rematchState}
            aiWeights={aiWeights}
            muted={muted}
            stampLoadoutIds={activeLoadoutIds}
            equippedCosmetics={
              profile && stampWallet
                ? {
                    victoryMotionId: stampWallet.equippedVictoryMotionId,
                    bidCutinId: stampWallet.equippedBidCutinId,
                    deputyRevealId: stampWallet.equippedDeputyRevealId,
                    roleCardEffectId: stampWallet.equippedRoleCardEffectId,
                  }
                : undefined
            }
            lastEarnedRewardPoints={lastMatchReward}
            onToggleMute={handleToggleMute}
            onOpenRules={() => setRulesOpen(true)}
            onOpenLogs={() => setLogsOpen(true)}
            onAddLog={handleAddLog}
            onSavePastGame={handleSavePastGame}
            onComRoundLearned={handleComRoundLearned}
            onComSaveChange={() => refreshSavedComMatch(false)}
            onPauseCom={handlePauseComGame}
            onRequeueRanked={handleRequeueRanked}
            onReturnLobby={handleReturnLobbyFromResult}
            onToggleRematchReady={handleToggleRematchReady}
            onRematchStartNow={handleRematchStartNow}
            onPauseFriend={handlePauseFriendGame}
            onLeave={handleLeaveGame}
            friendChatMessages={friendChatMessages}
            friendChatSelfId={friendChatSelfId}
            onSendFriendChat={handleSendFriendChat}
          />
        )}

        {screen === 'quiz' && (
          <QuizView guestId={profile?.internalUserId || guestId} onBack={() => setScreen('hub')} />
        )}

        {screen === 'strategy' && (
          <StrategyLabView
            onBack={() => setScreen('hub')}
            onWeightsUpdated={w => {
              const next = normalizeBotStrategy(w);
              saveLocalLearnedWeights(next);
              setAiWeights(next);
            }}
          />
        )}

        {screen === 'training' && (
          <TrainingView aiWeights={aiWeights} onBack={() => setScreen('hub')} />
        )}

        {screen === 'nap-lab' && (
          <NapPlanLabView aiWeights={aiWeights} onBack={() => setScreen('hub')} />
        )}

        {screen === 'past-games' && (
          <PastGamesView
            games={pastGames}
            onBack={() => setScreen('hub')}
            onImportGames={handleImportPastGames}
          />
        )}

        {screen === 'gacha' && (
          <GachaView
            isSignedIn={Boolean(profile)}
            wallet={stampWallet}
            guestLoadoutIds={guestLoadoutIds}
            loadoutLocked={isLoadoutLocked}
            busy={walletBusy}
            onUpdateLoadout={handleUpdateLoadout}
            onPullGacha={handlePullGacha}
            onEquipCosmetic={handleEquipCosmetic}
            onRequestSignIn={() => openProfileTab('account')}
            onBack={() => setScreen('hub')}
          />
        )}

        {screen === 'profile' && (
          <ProfileView
            profile={profile}
            authLoading={authLoading}
            initialTab={profileInitialTab}
            wallet={stampWallet}
            guestLoadoutIds={guestLoadoutIds}
            loadoutLocked={isLoadoutLocked}
            walletBusy={walletBusy}
            onUpdateLoadout={handleUpdateLoadout}
            onPullGacha={handlePullGacha}
            onEquipCosmetic={handleEquipCosmetic}
            notificationSettings={notificationSettings}
            notificationBusy={notificationBusy}
            onEnablePush={handleEnablePush}
            onDisablePush={handleDisablePush}
            onToggleEmailNotify={handleToggleEmailNotify}
            onTestPush={handleTestPush}
            onAuthSuccess={prof => {
              setProfile(prof);
              void ensureStampWallet(prof.internalUserId).then(setStampWallet).catch(() => {});
              setScreen('hub');
              showToast(`${prof.id} としてログインしました`);
            }}
            onProfileUpdate={prof => setProfile(prof)}
            onLogout={() => {
              setProfile(null);
              setStampWallet(null);
              setLastMatchReward(null);
              pendingPointClaimsRef.current = [];
              savePendingPointClaims([]);
              setNotificationSettings(null);
              showToast('ログアウトしました');
            }}
            onBack={() => setScreen('hub')}
          />
        )}

        <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />
        <GameLogModal open={logsOpen} logs={logs} onClose={() => setLogsOpen(false)} />
      </div>
    </CardSkinProvider>
  );
}
