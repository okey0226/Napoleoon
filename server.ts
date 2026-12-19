// server.ts — Full-stack Express + WebSocket Napoleon Server (Port 3000)

import express from 'express';
import http from 'http';
import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

import {
  SUITS,
  RANKS,
  SV,
  FACE,
  PLAYOFF_MAX_ITERATIONS,
  defaultStrategy,
  shuffledDeck,
  sortHand,
  sortFaceCards,
  legalCardsFor,
  PLAY_FREE_SECONDS,
  PLAY_POOL_SECONDS,
} from './src/game/constants.ts';
import type { BidSuit, Card, Contract, Rank, StrategyParams, Suit, TrickEntry } from './src/game/constants.ts';
import {
  ALL_52_CARD_IDS,
  computeExternalMatchRating,
  computeHighBidBonusDeltas,
  detectRoundBlunders,
  type PlayAuditStep,
  type RoundRatingRecord,
} from './src/game/external-rating.ts';
import {
  winningEntry,
  canDeclareWin,
  chooseDiscard,
  chooseNapoleonCall,
  chooseCardToPlay,
  chooseCardWithMCTS,
  strongestSuit,
  colorStrength,
  ntHandStrength,
  determineRole,
  decideNextBid,
  extractReceivedSignals,
} from './src/game/ai-tactics.ts';
import {
  runSelfPlayBatch,
  generateInsights,
} from './src/game/ai-simulator.ts';
import type { SimulatorStorageAdapter, StrategyLogRow } from './src/game/ai-simulator.ts';
import {
  AI_RULE_VERSION,
  INTERNAL_SELF_LEARN_CONFIG,
  clampLearnedStrategy,
  normalizeBotStrategy,
  evolveWeightsFromRound,
  parseRoundLearningSample,
} from './src/game/ai-self-learn.ts';
import {
  evaluateOnlineBidAsync,
  evaluateOnlineCallAsync,
  evaluateOnlineDiscardAsync,
  evaluateOnlinePlayMultiShard,
  isOnlineSoloForced,
  shutdownOnlineBotPool,
  warmupOnlineBotPool,
} from './src/game/online-bot-ai.ts';
import {
  buildMatchAnalysisPrompt,
  normalizeAnalysisReport,
  parsePastGamePayload,
} from './src/game/game-analysis.ts';
import { summarizeRoundTricks, type RoundTrickLog } from './src/game/stats.ts';
import { STAMP_COOLDOWN_MS, findBankaraStamp, parseStampVariantId } from './src/utils/rankedHelpers.ts';
import {
  EMPTY_EQUIPPED_COSMETICS,
  resolveAbandonedSeatsForMatch,
  resolveDeputyRevealIdForView,
  sanitizeEquippedCosmetics,
  toPublicPlayerCosmetics,
  type EquippedCosmeticsPayload,
} from './src/utils/onlineCosmetics.ts';
import {
  getQuestion,
  QUIZ_CATEGORIES,
  QUIZ_COUNTS,
  makeQuestionId,
} from './src/game/quiz-questions.ts';
import { computeAllLastSummary, computeTeamMinBid, finalAuctionRule } from './src/game/engine.ts';
import {
  resolveContractBidNum,
  resolveAllLastEffectiveBid,
  resolveContractEffectiveNum,
  evaluateRoundEarlyFinish,
  buildViewerSafeContract,
  buildBotPlaySafeContract,
} from './src/game/all-last-contract.ts';
import {
  TURN_FREE_SECONDS,
  TURN_BANK_SECONDS,
  AUCTION_IDLE_SECONDS,
  COM_AUCTION_EXTRA_DELAY_MS,
  hasMatchTimeLimit,
  getAllLastConfirmTimeoutMs,
  consumeTurnBank,
} from './src/game/timers.ts';
import {
  AUCTION_BID_COOLDOWN_MS,
  buildFriendLobbyPayload,
  buildFriendNextRoundReadyView,
  buildOnlineAllLastForcedNotice,
  classifyAuctionBid,
  evaluateFriendNextRoundReady,
  findCompletedMatchSeat,
  isAuctionBidLocked,
  joinOrCreateFriendRoom,
  markConnDisconnectedInFriendRooms,
  pruneCompletedMatches,
  pruneExpiredFriendRooms,
  reattachFriendRoomMember,
  removeConnFromRooms,
  resolveOnlineAllLastForcedSeat,
  shouldAutoConfirmDisconnectedSeat,
  shouldAutoStartFriendRoom,
  shouldBotTakeoverOnDisconnect,
  shouldTickAdvanceOnlineRoundResult,
  shuffleSeats,
  validateOnlineDeputyCall,
  type CompletedMatchEntry,
} from './src/game/online-room-utils.ts';
import {
  FriendChatStore,
  resolveGatheringDisplayNames,
} from './src/utils/friendChat.ts';
import { normalizeRoomCode } from './src/utils/profileHelpers.ts';
import {
  MAX_PUSH_SUBSCRIPTIONS_PER_USER,
  markRankedQueueDisconnected,
  pruneExpiredRankedQueue,
  reattachRankedQueueByUid,
  removeRankedQueueEntry,
  sanitizeEmail,
  selectEmailAlertRecipients,
  upsertRankedQueueEntry,
  validatePushSubscription,
  type RankedQueueEntry,
  type RegisteredNotificationPlayer,
} from './src/game/ranked-queue.ts';
import {
  canGroupRequeueRanked,
  canHostForceStartFriendRematch,
  createRematchGroup,
  findRematchMember,
  getReadyConnectedMembers,
  markMemberReturnedToLobby,
  markRematchMemberDisconnected,
  pruneExpiredRematchGroups,
  reattachRematchMemberByUid,
  serializeRematchView,
  setMemberRematchStatus,
  shouldAutoStartRematch,
  type RematchGroup,
  type RematchMember,
} from './src/game/rematch.ts';
import {
  getEmailDeliveryProvider,
  resolveVapidKeys,
  sendRankedQueueAlertEmails,
  sendWebPushToSubscriptions,
  verifyFirebaseIdToken,
  type VapidKeyPair,
  type VerifiedFirebaseToken,
} from './src/server/notifications.ts';

const PORT = Number(process.env.PORT || 3000);
const IS_CLOUD_RUN = Boolean(process.env.K_SERVICE || process.env.K_REVISION);
const IS_DEV_SERVER =
  process.env.NODE_ENV === 'development' ||
  process.env.npm_lifecycle_event === 'dev' ||
  String(process.env.K_SERVICE || '').startsWith('ais-dev-');
const DIST_PATH = path.resolve(process.cwd(), 'dist');
const DIST_INDEX_PATH = path.join(DIST_PATH, 'index.html');
const IS_PRODUCTION =
  process.env.NODE_ENV === 'production' ||
  (IS_CLOUD_RUN && !IS_DEV_SERVER);

const FIREBASE_PROJECT_ID = (() => {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (typeof cfg?.projectId === 'string' && cfg.projectId.trim()) {
        return cfg.projectId.trim();
      }
    }
  } catch {}
  return (process.env.FIREBASE_PROJECT_ID || '').trim();
})();

function resolveWritableDataDir(): string {
  const primary = path.resolve(process.cwd(), '.data');
  try {
    if (!fs.existsSync(primary)) fs.mkdirSync(primary, { recursive: true });
    const probe = path.join(primary, `.probe-${process.pid}`);
    fs.writeFileSync(probe, '1', 'utf8');
    fs.unlinkSync(probe);
    return primary;
  } catch {
    const fallback = path.join(os.tmpdir(), 'napoleon-data');
    try {
      if (!fs.existsSync(fallback)) fs.mkdirSync(fallback, { recursive: true });
    } catch {}
    return fallback;
  }
}

const DATA_DIR = resolveWritableDataDir();
const STORE_PATH = path.join(DATA_DIR, 'store.json');

interface UserRecord {
  internalUserId: string;
  id: string;
  passHash: string;
  salt: string;
  dorm?: string;
  rating: number;
  games: number;
  wins: number;
  comRating: number;
  comGames: number;
  comWins: number;
  comRatingSeason?: number;
  stats: Record<string, number>;
  createdAt: number;
}

interface StoreData {
  users: Record<string, UserRecord>;
  sessions: Record<string, { userId: string; expiresAt: number }>;
  quizAnswers: Record<string, Record<string, number>>; // userIdOrGuest -> questionId -> choiceIndex
  aiStrategyLogs: StrategyLogRow[];
  aiHallOfFame: Array<{ generation: number; params: string; avg_rating_delta: number }>;
  aiDiscardMetrics: Array<Record<string, any>>;
  aiTopWeights: StrategyParams;
  aiExperience: {
    ruleVersion: number;
    stateCache: Record<string, { card_win_rates: string; samples: number; generation: number }>;
    tacticExp: Record<string, { tacticId: string; situationHash: string; wins: number; samples: number }>;
    bidTacticExp: Record<string, { bidTacticId: string; situationHash: string; wins: number; samples: number; sameTwoRisk: number }>;
    sameTwoEvents: Array<Record<string, any>>;
  };
  napLabLogs: Array<Record<string, any>>;
  vapidKeys: VapidKeyPair | null;
  notificationPlayers: Record<string, RegisteredNotificationPlayer>;
}

function defaultStore(): StoreData {
  return {
    users: {},
    sessions: {},
    quizAnswers: {},
    aiStrategyLogs: [],
    aiHallOfFame: [],
    aiDiscardMetrics: [],
    aiTopWeights: normalizeBotStrategy(defaultStrategy()),
    aiExperience: {
      ruleVersion: AI_RULE_VERSION,
      stateCache: {},
      tacticExp: {},
      bidTacticExp: {},
      sameTwoEvents: [],
    },
    napLabLogs: [],
    vapidKeys: null,
    notificationPlayers: {},
  };
}

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const base = defaultStore();
      const expEpochValid = Number(parsed?.aiExperience?.ruleVersion) === AI_RULE_VERSION;
      const weightsEpochValid = Number(parsed?.aiTopWeights?.ruleVersion) === AI_RULE_VERSION;
      const rawUsers = (parsed.users && typeof parsed.users === 'object') ? parsed.users as Record<string, UserRecord> : {};
      const migratedUsers: Record<string, UserRecord> = {};
      for (const [k, u] of Object.entries(rawUsers)) {
        if (!u || typeof u !== 'object') continue;
        if ((Number(u.comRatingSeason) || 1) < 2) {
          migratedUsers[k] = {
            ...u,
            comRating: 1000,
            comGames: 0,
            comWins: 0,
            comRatingSeason: 2,
          };
        } else {
          migratedUsers[k] = u;
        }
      }
      return {
        ...base,
        ...parsed,
        users: migratedUsers,
        aiHallOfFame: Array.isArray(parsed.aiHallOfFame)
          ? [...parsed.aiHallOfFame]
              .sort((a: any, b: any) => (Number(b?.avg_rating_delta) || 0) - (Number(a?.avg_rating_delta) || 0))
              .slice(0, 30)
          : [],
        aiExperience: expEpochValid
          ? { ...base.aiExperience, ...parsed.aiExperience, ruleVersion: AI_RULE_VERSION }
          : base.aiExperience,
        aiTopWeights: (parsed.aiTopWeights && weightsEpochValid)
          ? normalizeBotStrategy(parsed.aiTopWeights)
          : normalizeBotStrategy(defaultStrategy()),
        vapidKeys: parsed.vapidKeys && parsed.vapidKeys.publicKey && parsed.vapidKeys.privateKey ? parsed.vapidKeys : null,
        notificationPlayers: parsed.notificationPlayers && typeof parsed.notificationPlayers === 'object' ? parsed.notificationPlayers : {},
      };
    }
  } catch (e) {
    console.warn('[store] load fallback:', (e as Error).message);
  }
  return defaultStore();
}

const store: StoreData = loadStore();

function persistStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(store), 'utf8');
  } catch (e) {
    console.warn('[store] persist error:', (e as Error).message);
  }
}

let vapidKeys: VapidKeyPair = { publicKey: '', privateKey: '' };
try {
  const resolvedVapid = resolveVapidKeys(store.vapidKeys);
  vapidKeys = resolvedVapid.keys;
  if (resolvedVapid.generated) {
    store.vapidKeys = vapidKeys;
    persistStore();
  }
} catch (e) {
  console.warn('[notifications] vapid init skipped:', (e as Error).message);
}

function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(password, s, 64).toString('hex');
  return { hash: h, salt: s };
}

function publicUser(u: UserRecord) {
  return {
    internalUserId: u.internalUserId,
    id: u.id,
    dorm: u.dorm || '',
    rating: u.rating,
    games: u.games,
    wins: u.wins,
    comRating: u.comRating,
    comGames: u.comGames,
    comWins: u.comWins,
    stats: u.stats || {},
  };
}

function getSessionUser(req: express.Request): UserRecord | null {
  const token = String(req.headers['x-session-token'] || '');
  if (!token) return null;
  const sess = store.sessions[token];
  if (!sess || sess.expiresAt < Date.now()) return null;
  return store.users[sess.userId] || null;
}

const simulatorAdapter: SimulatorStorageAdapter = {
  async getTopStrategies(limit = 10) {
    return [...store.aiStrategyLogs].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta).slice(0, limit);
  },
  async getHallOfFame(limit = 5) {
    return [...store.aiHallOfFame].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta).slice(0, limit);
  },
  async saveStrategyLogs(rows, metrics, bestWeights) {
    let nextId = store.aiStrategyLogs.reduce((m, r) => Math.max(m, r.id || 0), 0) + 1;
    for (const r of rows) store.aiStrategyLogs.push({ ...r, id: nextId++ });
    store.aiStrategyLogs.sort((a, b) => b.avg_rating_delta - a.avg_rating_delta);
    if (store.aiStrategyLogs.length > 100) store.aiStrategyLogs.length = 100;
    store.aiDiscardMetrics.push(...metrics);
    if (store.aiDiscardMetrics.length > 200) store.aiDiscardMetrics.splice(0, store.aiDiscardMetrics.length - 200);
    if (bestWeights) store.aiTopWeights = normalizeBotStrategy(bestWeights);
    persistStore();
  },
  async saveHallOfFame(generation, params, avg_rating_delta) {
    store.aiHallOfFame.push({ generation, params: JSON.stringify(params), avg_rating_delta });
    store.aiHallOfFame.sort((a, b) => b.avg_rating_delta - a.avg_rating_delta);
    if (store.aiHallOfFame.length > 30) store.aiHallOfFame.length = 30;
    persistStore();
  },
  async saveExperience(items) {
    store.aiExperience.ruleVersion = AI_RULE_VERSION;
    for (const s of items.stateExp) {
      const prev = store.aiExperience.stateCache[s.hash];
      store.aiExperience.stateCache[s.hash] = {
        card_win_rates: s.rates,
        samples: (prev?.samples || 0) + s.samples,
        generation: Math.max(prev?.generation || 0, s.gen),
      };
    }
    const stateKeys = Object.keys(store.aiExperience.stateCache);
    if (stateKeys.length > 4000) {
      stateKeys.sort((a, b) => (store.aiExperience.stateCache[a]?.generation || 0) - (store.aiExperience.stateCache[b]?.generation || 0));
      for (let i = 0; i < stateKeys.length - 4000; i++) delete store.aiExperience.stateCache[stateKeys[i]];
    }
    for (const t of items.tacticExp) {
      const k = `${t.tacticId}::${t.situationHash}`;
      const prev = store.aiExperience.tacticExp[k];
      store.aiExperience.tacticExp[k] = {
        tacticId: t.tacticId,
        situationHash: t.situationHash,
        wins: (prev?.wins || 0) + t.wins,
        samples: (prev?.samples || 0) + t.samples,
      };
    }
    const tacticKeys = Object.keys(store.aiExperience.tacticExp);
    if (tacticKeys.length > 2500) {
      tacticKeys.sort((a, b) => (store.aiExperience.tacticExp[a]?.samples || 0) - (store.aiExperience.tacticExp[b]?.samples || 0));
      for (let i = 0; i < tacticKeys.length - 2500; i++) delete store.aiExperience.tacticExp[tacticKeys[i]];
    }
    for (const b of items.bidTacticExp) {
      const k = `${b.bidTacticId}::${b.situationHash}`;
      const prev = store.aiExperience.bidTacticExp[k];
      const total = (prev?.samples || 0) + b.samples;
      store.aiExperience.bidTacticExp[k] = {
        bidTacticId: b.bidTacticId,
        situationHash: b.situationHash,
        wins: (prev?.wins || 0) + b.wins,
        samples: total,
        sameTwoRisk: total > 0 ? (((prev?.sameTwoRisk || 0) * (prev?.samples || 0) + (b.sameTwoRisk || 0) * b.samples) / total) : 0,
      };
    }
    const bidKeys = Object.keys(store.aiExperience.bidTacticExp);
    if (bidKeys.length > 1500) {
      bidKeys.sort((a, b) => (store.aiExperience.bidTacticExp[a]?.samples || 0) - (store.aiExperience.bidTacticExp[b]?.samples || 0));
      for (let i = 0; i < bidKeys.length - 1500; i++) delete store.aiExperience.bidTacticExp[bidKeys[i]];
    }
    if (items.sameTwoEvents.length) {
      store.aiExperience.sameTwoEvents.push(...items.sameTwoEvents);
      if (store.aiExperience.sameTwoEvents.length > 300) {
        store.aiExperience.sameTwoEvents.splice(0, store.aiExperience.sameTwoEvents.length - 300);
      }
    }
    persistStore();
  },
};

// ============================================================
// Express App & REST API Routes
// ============================================================
const app = express();
const SERVER_START_AT = Date.now();
app.set('trust proxy', 1);
const EXTRA_ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean),
);

function isAllowedCorsOrigin(origin: string): boolean {
  if (EXTRA_ALLOWED_ORIGINS.has(origin)) return true;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return false;
    return (
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1' ||
      u.hostname.endsWith('.web.app') ||
      u.hostname.endsWith('.firebaseapp.com') ||
      u.hostname.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  const origin = req.headers.origin;
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,x-guest-id');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});
app.use(express.json({ limit: '2mb' }));

app.get('/healthz', (_req, res) => res.status(200).send('OK'));
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    status: 'ok',
    uptimeSec: Math.floor((Date.now() - SERVER_START_AT) / 1000),
    onlinePlayers: conns.size,
    activeMatches: matches.size,
    env: IS_PRODUCTION ? 'production' : 'development',
  });
});

// Account Auth is handled via Firebase Google Authentication + Firestore
app.post('/api/account/register', (_req, res) => {
  res.status(410).json({ error: '登録はGoogleアカウント認証に移行しました' });
});
app.post('/api/account/login', (_req, res) => {
  res.status(410).json({ error: 'ログインはGoogleアカウント認証に移行しました' });
});
app.get('/api/account/me', (_req, res) => {
  res.status(410).json({ error: 'アカウント情報はFirebaseから取得します' });
});
app.post('/api/account/update-dorm', (_req, res) => {
  res.status(410).json({ error: 'プロフィール更新はFirestoreへ直接保存されます' });
});
app.post('/api/com-match/finish', (_req, res) => {
  res.json({ ok: true });
});
app.get('/api/rating/top', (_req, res) => {
  res.json({ ranked: [] });
});

// Quiz API (supports authenticated user OR guest client ID)
function getQuizActorId(req: express.Request): string {
  const u = getSessionUser(req);
  if (u) return u.internalUserId;
  return String(req.headers['x-guest-id'] || 'guest-default');
}

app.get('/api/quiz/progress', (req, res) => {
  const actorId = getQuizActorId(req);
  const answeredMap = store.quizAnswers[actorId] || {};
  const perCategory: Record<string, { answered: number; total: number }> = {};
  const unanswered: string[] = [];
  let total = 0;
  let answered = 0;
  for (const c of QUIZ_CATEGORIES) {
    let catAns = 0;
    const catTotal = QUIZ_COUNTS[c];
    for (let i = 0; i < catTotal; i++) {
      const id = makeQuestionId(c, i);
      if (answeredMap[id] !== undefined) catAns++;
      else unanswered.push(id);
    }
    perCategory[c] = { answered: catAns, total: catTotal };
    total += catTotal;
    answered += catAns;
  }
  const nextQuestionId = unanswered.length ? unanswered[0] : makeQuestionId('play', 0);
  res.json({ total, answered, perCategory, nextQuestionId });
});

app.get('/api/quiz/q/:id', (req, res) => {
  const q = getQuestion(req.params.id);
  if (!q) { res.status(404).json({ error: 'not found' }); return; }
  const actorId = getQuizActorId(req);
  const myAnswer = store.quizAnswers[actorId]?.[q.id] ?? null;
  const reveal = myAnswer !== null;

  const counts = q.options.map(o => ({ index: o.index, count: 0 }));
  let totalAnswers = 0;
  for (const map of Object.values(store.quizAnswers)) {
    const c = map[q.id];
    if (c !== undefined && counts[c]) {
      counts[c].count++;
      totalAnswers++;
    }
  }

  res.json({
    id: q.id,
    category: q.category,
    title: q.title,
    scenario: q.scenario,
    options: q.options,
    myAnswer,
    reveal,
    stats: reveal ? counts : null,
    totalAnswers: reveal ? totalAnswers : null,
    aiAnswerIndex: reveal ? q.aiAnswerIndex : null,
    explanation: reveal ? q.explanation : null,
  });
});

app.post('/api/quiz/answer', (req, res) => {
  const questionId = String(req.body?.questionId || '');
  const choiceIndex = Number(req.body?.choiceIndex);
  const q = getQuestion(questionId);
  if (!q) { res.status(404).json({ error: 'question not found' }); return; }
  if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex >= q.options.length) {
    res.status(400).json({ error: 'invalid choice' });
    return;
  }
  const actorId = getQuizActorId(req);
  if (!store.quizAnswers[actorId]) store.quizAnswers[actorId] = {};
  store.quizAnswers[actorId][questionId] = choiceIndex;
  persistStore();
  res.json({ ok: true, myAnswer: choiceIndex });
});

app.post('/api/quiz/reset', (req, res) => {
  const actorId = getQuizActorId(req);
  store.quizAnswers[actorId] = {};
  persistStore();
  res.json({ ok: true });
});

// Internal background COM self-learning state (zero UI clutter)
// Disable idle background CPU self-play timer by default on Cloud Run / production so health probes stay unblocked.
const internalSelfLearnEnabled =
  INTERNAL_SELF_LEARN_CONFIG.enabled &&
  process.env.AI_SELF_LEARN_ENABLED !== 'false' &&
  (!IS_CLOUD_RUN && !IS_PRODUCTION || process.env.ENABLE_IDLE_SELF_LEARN === 'true');
let selfLearnRunning = false;
let selfLearnRuns = 0;
let selfLearnLastRunAt = 0;
let selfLearnLastGeneration = 0;

// AI Strategy Lab & Experience APIs
app.get('/api/ai/top-strategy', (_req, res) => {
  res.json({
    weights: store.aiTopWeights,
    games: store.aiStrategyLogs.length,
    selfLearn: {
      enabled: internalSelfLearnEnabled,
      runs: selfLearnRuns,
      lastRunAt: selfLearnLastRunAt,
      lastGeneration: selfLearnLastGeneration,
    },
  });
});

app.post('/api/ai/learn-round', (req, res) => {
  const sample = parseRoundLearningSample(req.body);
  if (!sample) {
    return res.status(400).json({ error: 'invalid round learning sample' });
  }
  store.aiTopWeights = normalizeBotStrategy(evolveWeightsFromRound(store.aiTopWeights, sample));
  persistStore();
  res.json({ ok: true, weights: store.aiTopWeights });
});

// Server-side Gemini Match Analysis (PastGamesView AI Coach)

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const MATCH_ANALYSIS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    overallScore: { type: Type.INTEGER, description: '0〜100の総合プレイ評価点' },
    grade: { type: Type.STRING, description: 'S, A+, A, B+, B, C+, C, D のいずれか' },
    headline: { type: Type.STRING, description: '対局を一言で総括する日本語見出し' },
    summary: { type: Type.STRING, description: '対局全体の詳細な日本語総評' },
    subScores: {
      type: Type.OBJECT,
      properties: {
        bidding: { type: Type.INTEGER, description: '立ち精度 (0〜100)' },
        napoleonPlay: { type: Type.INTEGER, description: 'ナポレオン運用 (0〜100)' },
        deputyPlay: { type: Type.INTEGER, description: '副官連携 (0〜100)' },
        allianceDefense: { type: Type.INTEGER, description: '連合軍守備 (0〜100)' },
        riskManagement: { type: Type.INTEGER, description: 'リスク管理 (0〜100)' },
      },
      required: ['bidding', 'napoleonPlay', 'deputyPlay', 'allianceDefense', 'riskManagement'],
    },
    mistakes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          round: { type: Type.INTEGER, nullable: true, description: '該当局番号。対局全体ならnull' },
          severity: { type: Type.STRING, description: 'critical, major, minor のいずれか' },
          category: { type: Type.STRING, description: 'ミスの分類（宣言判断・絵札管理・副官連携・連合軍守備・オーラス戦略など）' },
          title: { type: Type.STRING, description: 'ミスの要約タイトル' },
          detail: { type: Type.STRING, description: '何がミスだったか、どの程度失点・敗因に直結したかの詳細' },
          improvement: { type: Type.STRING, description: '次に同じ局面でどうプレイすべきかの具体的改善策' },
        },
        required: ['severity', 'category', 'title', 'detail', 'improvement'],
      },
    },
    strengths: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '良かったプレイ・強みの箇条書き',
    },
    roundReviews: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          round: { type: Type.INTEGER, description: '局番号' },
          score: { type: Type.INTEGER, description: 'その局のプレイ評価点 (0〜100)' },
          verdict: { type: Type.STRING, description: 'excellent, good, mistake, blunder のいずれか' },
          note: { type: Type.STRING, description: 'その局の具体的な一言講評' },
        },
        required: ['round', 'score', 'verdict', 'note'],
      },
    },
    nextMatchAdvice: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: '次戦に向けた具体的なアクションアイテム',
    },
  },
  required: [
    'overallScore',
    'grade',
    'headline',
    'summary',
    'subScores',
    'mistakes',
    'strengths',
    'roundReviews',
    'nextMatchAdvice',
  ],
};

const GEMINI_ANALYSIS_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;

async function generateMatchAnalysisWithFallback(
  ai: GoogleGenAI,
  systemInstruction: string,
  prompt: string,
) {
  let lastErr: unknown = null;
  for (const model of GEMINI_ANALYSIS_MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: MATCH_ANALYSIS_SCHEMA,
          },
        });
        return { response, model };
      } catch (err) {
        lastErr = err;
        const msg = String((err as Error)?.message || '');
        const status = Number((err as any)?.status || (err as any)?.code || 0);
        if (status === 400 || status === 403) {
          throw err;
        }
        if (status === 429 || status === 404 || /RESOURCE_EXHAUSTED|quota|NOT_FOUND/i.test(msg)) {
          // Try next approved Gemini model before surfacing quota/model error
          break;
        }
        if (attempt < 1) {
          await new Promise(resolve => setTimeout(resolve, 450 * Math.pow(2, attempt)));
        }
      }
    }
  }
  throw lastErr;
}

app.post('/api/ai/analyze-game', async (req, res) => {
  const game = parsePastGamePayload(req.body?.game ?? req.body);
  if (!game) {
    return res.status(400).json({ error: '分析対象の対局データが不正です。' });
  }

  const ai = createGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: 'AI分析を利用するためのAPIキーが設定されていません。Settings > Secrets を確認してください。',
    });
  }

  try {
    const { systemInstruction, prompt } = buildMatchAnalysisPrompt(game);
    const { response, model } = await generateMatchAnalysisWithFallback(ai, systemInstruction, prompt);
    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return res.status(502).json({ error: 'AIから分析結果を取得できませんでした。時間をおいて再試行してください。' });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      parsed = JSON.parse(cleaned);
    }

    const analysis = normalizeAnalysisReport(parsed, game, model);
    if (!analysis) {
      return res.status(502).json({ error: 'AI分析結果の形式を解釈できませんでした。再試行してください。' });
    }

    return res.json({ ok: true, analysis });
  } catch (err) {
    const msg = String((err as Error)?.message || '');
    const status = Number((err as any)?.status || (err as any)?.code || 0);
    console.error('[ai-analyze-game] error:', status, msg);

    if (status === 403 || status === 400 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
      return res.status(502).json({
        error: 'Gemini APIキーが無効または権限不足です。Settings > Secrets を確認してください。',
      });
    }
    if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg)) {
      return res.status(429).json({
        error: 'AI分析の利用上限に達しました。しばらく待つか、Settings > Secrets で課金設定済みAPIキーをご確認ください。',
      });
    }
    return res.status(502).json({
      error: 'AI分析の実行中にエラーが発生しました。時間をおいて再試行してください。',
    });
  }
});

app.get('/api/ai/strategies', (_req, res) => {
  res.json({ strategies: [...store.aiStrategyLogs].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta).slice(0, 30) });
});

app.get('/api/ai/insights', (_req, res) => {
  const top = [...store.aiStrategyLogs].sort((a, b) => b.avg_rating_delta - a.avg_rating_delta);
  res.json({ insights: generateInsights(top), hallOfFameCount: store.aiHallOfFame.length });
});

app.get('/api/ai/experience', (_req, res) => {
  res.json({
    stateCount: Object.keys(store.aiExperience.stateCache).length,
    tacticCount: Object.keys(store.aiExperience.tacticExp).length,
    bidTacticCount: Object.keys(store.aiExperience.bidTacticExp).length,
    sameTwoEvents: store.aiExperience.sameTwoEvents.slice(-20),
    stateCache: store.aiExperience.stateCache,
  });
});

app.get('/api/ai/discard-metrics', (_req, res) => {
  res.json({ metrics: store.aiDiscardMetrics.slice(-30) });
});

app.post('/api/ai/run-selfplay', async (req, res) => {
  try {
    const matches = Math.max(1, Math.min(5, Number(req.body?.matches) || 2));
    const result = await runSelfPlayBatch(simulatorAdapter, matches);
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/ai/learn', (req, res) => {
  try {
    const bodyVersion = Number(req.body?.ruleVersion);
    if (bodyVersion !== AI_RULE_VERSION) {
      res.json({ ok: true, skipped: 'stale_rule_version', ruleVersion: AI_RULE_VERSION });
      return;
    }
    store.aiExperience.ruleVersion = AI_RULE_VERSION;
    const entries = Array.isArray(req.body?.stateExp) ? req.body.stateExp : [];
    for (const s of entries) {
      if (!s?.hash) continue;
      const prev = store.aiExperience.stateCache[s.hash];
      store.aiExperience.stateCache[s.hash] = {
        card_win_rates: typeof s.rates === 'string' ? s.rates : JSON.stringify(s.rates || {}),
        samples: (prev?.samples || 0) + (Number(s.samples) || 1),
        generation: prev?.generation || 1,
      };
    }
    persistStore();
    res.json({ ok: true, ruleVersion: AI_RULE_VERSION });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.post('/api/nap-lab/save', (req, res) => {
  store.napLabLogs.push({ ...req.body, createdAt: Date.now() });
  if (store.napLabLogs.length > 200) store.napLabLogs.splice(0, store.napLabLogs.length - 200);
  persistStore();
  res.json({ ok: true, count: store.napLabLogs.length });
});

app.get('/api/nap-lab/learning-stats', (_req, res) => {
  res.json({
    totalRuns: store.napLabLogs.length,
    recent: store.napLabLogs.slice(-20).reverse(),
  });
});

// ============================================================
// Ranked Queue Push & Email Notification API
// ============================================================
let lastKnownPublicOrigin = (process.env.APP_URL || '').trim().replace(/\/+$/, '');

function capturePublicOrigin(req: express.Request) {
  const origin = req.get('origin');
  if (origin && /^https?:\/\//i.test(origin) && !/localhost|127\.0\.0\.1/i.test(origin)) {
    lastKnownPublicOrigin = origin.replace(/\/+$/, '');
    return;
  }
  const host = req.get('x-forwarded-host') || req.get('host');
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  if (host && !/localhost|127\.0\.0\.1/i.test(host)) {
    lastKnownPublicOrigin = `${proto}://${host}`.replace(/\/+$/, '');
  }
}

async function authenticateFirebaseRequest(req: express.Request): Promise<VerifiedFirebaseToken | null> {
  const authHeader = req.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token || !FIREBASE_PROJECT_ID) return null;
  return verifyFirebaseIdToken(token, FIREBASE_PROJECT_ID);
}

function buildNotificationSettingsResponse(uid: string) {
  const player = store.notificationPlayers[uid];
  const emailProvider = getEmailDeliveryProvider();
  const registeredPlayersCount = Object.values(store.notificationPlayers).filter(
    p => p.emailNotifyOnRankedJoin && sanitizeEmail(p.email),
  ).length;
  return {
    emailNotifyOnRankedJoin: player ? Boolean(player.emailNotifyOnRankedJoin) : true,
    pushSubscribed: Boolean(player && player.pushSubscriptions.length > 0),
    pushDeviceCount: player ? player.pushSubscriptions.length : 0,
    emailDeliveryConfigured: emailProvider !== 'none',
    emailProvider,
    registeredPlayersCount,
  };
}

function upsertNotificationPlayerFromToken(token: VerifiedFirebaseToken, displayNameRaw?: unknown): RegisteredNotificationPlayer {
  const existing = store.notificationPlayers[token.uid];
  const displayName =
    (typeof displayNameRaw === 'string' && displayNameRaw.trim().slice(0, 24)) ||
    existing?.displayName ||
    (token.name ? token.name.trim().slice(0, 24) : '') ||
    'プレイヤー';
  const email = sanitizeEmail(token.email) || existing?.email || '';
  const record: RegisteredNotificationPlayer = {
    uid: token.uid,
    displayName,
    email,
    emailNotifyOnRankedJoin: existing ? existing.emailNotifyOnRankedJoin : true,
    pushSubscriptions: existing ? existing.pushSubscriptions : [],
    updatedAt: Date.now(),
    lastRankedEmailAt: existing ? existing.lastRankedEmailAt : 0,
  };
  store.notificationPlayers[token.uid] = record;
  return record;
}

function pruneExpiredPushEndpoints(uid: string, expiredEndpoints: string[]) {
  if (!expiredEndpoints.length) return;
  const player = store.notificationPlayers[uid];
  if (!player) return;
  const expiredSet = new Set(expiredEndpoints);
  const before = player.pushSubscriptions.length;
  player.pushSubscriptions = player.pushSubscriptions.filter(s => !expiredSet.has(s.endpoint));
  if (player.pushSubscriptions.length !== before) {
    player.updatedAt = Date.now();
    persistStore();
  }
}

app.get('/api/notifications/vapid-public-key', (req, res) => {
  capturePublicOrigin(req);
  res.json({ publicKey: vapidKeys.publicKey });
});

app.post('/api/notifications/register', async (req, res) => {
  capturePublicOrigin(req);
  const token = await authenticateFirebaseRequest(req);
  if (!token) {
    res.status(401).json({ error: '認証が必要です。Googleログイン後に再度お試しください。' });
    return;
  }
  upsertNotificationPlayerFromToken(token, req.body?.displayName);
  persistStore();
  res.json({ ok: true, settings: buildNotificationSettingsResponse(token.uid) });
});

app.post('/api/notifications/preferences', async (req, res) => {
  capturePublicOrigin(req);
  const token = await authenticateFirebaseRequest(req);
  if (!token) {
    res.status(401).json({ error: '認証が必要です。' });
    return;
  }
  const record = upsertNotificationPlayerFromToken(token, req.body?.displayName);
  if (typeof req.body?.emailNotifyOnRankedJoin === 'boolean') {
    record.emailNotifyOnRankedJoin = req.body.emailNotifyOnRankedJoin;
    record.updatedAt = Date.now();
  }
  persistStore();
  res.json({ ok: true, settings: buildNotificationSettingsResponse(token.uid) });
});

app.post('/api/notifications/push-subscribe', async (req, res) => {
  capturePublicOrigin(req);
  const token = await authenticateFirebaseRequest(req);
  if (!token) {
    res.status(401).json({ error: '認証が必要です。' });
    return;
  }
  const sub = validatePushSubscription(req.body?.subscription);
  if (!sub) {
    res.status(400).json({ error: 'プッシュ購読情報の形式が不正です。' });
    return;
  }
  const record = upsertNotificationPlayerFromToken(token, req.body?.displayName);
  const filtered = record.pushSubscriptions.filter(s => s.endpoint !== sub.endpoint);
  filtered.push(sub);
  if (filtered.length > MAX_PUSH_SUBSCRIPTIONS_PER_USER) {
    filtered.splice(0, filtered.length - MAX_PUSH_SUBSCRIPTIONS_PER_USER);
  }
  record.pushSubscriptions = filtered;
  record.updatedAt = Date.now();
  persistStore();
  res.json({ ok: true, settings: buildNotificationSettingsResponse(token.uid) });
});

app.post('/api/notifications/push-unsubscribe', async (req, res) => {
  const token = await authenticateFirebaseRequest(req);
  if (!token) {
    res.status(401).json({ error: '認証が必要です。' });
    return;
  }
  const record = store.notificationPlayers[token.uid];
  if (record) {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    if (endpoint) {
      record.pushSubscriptions = record.pushSubscriptions.filter(s => s.endpoint !== endpoint);
    } else {
      record.pushSubscriptions = [];
    }
    record.updatedAt = Date.now();
    persistStore();
  }
  res.json({ ok: true, settings: buildNotificationSettingsResponse(token.uid) });
});

app.post('/api/notifications/test-push', async (req, res) => {
  const token = await authenticateFirebaseRequest(req);
  if (!token) {
    res.status(401).json({ error: '認証が必要です。' });
    return;
  }
  const record = store.notificationPlayers[token.uid];
  if (!record || record.pushSubscriptions.length === 0) {
    res.status(400).json({ error: 'プッシュ通知が登録されていません。先に通知をONにしてください。' });
    return;
  }
  const result = await sendWebPushToSubscriptions(
    record.pushSubscriptions,
    {
      title: 'Napoleon 通知テスト',
      body: '5人集まったらこの形式でスマホに通知が届きます。',
      url: '/',
      tag: 'napoleon-test-push',
    },
    vapidKeys,
  );
  pruneExpiredPushEndpoints(token.uid, result.expiredEndpoints);
  if (result.sent === 0) {
    res.status(502).json({ error: '通知を送信できませんでした。一度OFFにして再登録してください。' });
    return;
  }
  res.json({ ok: true, sent: result.sent });
});

// ============================================================
// Online Multiplayer WebSocket Server (/ws) — Strict v1.2 Rules
// ============================================================
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false });

interface WsConn {
  id: string;
  ws: WebSocket;
  isAlive: boolean;
  authUserId: string | null;
  clientId: string | null;
  username: string;
  rating: number;
  cosmetics: EquippedCosmeticsPayload;
  send: (msg: any) => void;
}

const conns = new Map<string, WsConn>();
const matches = new Map<string, any>();
const connMatch = new Map<string, string>();
const queues = { ranked: [] as RankedQueueEntry[] };
const friendRooms = new Map<string, any>();
const rematchGroups = new Map<string, RematchGroup>();
const completedMatches = new Map<string, CompletedMatchEntry<any>>();
// 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）
const friendChatStore = new FriendChatStore();

function sanitizeClientId(raw: unknown): string | null {
  return typeof raw === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(raw) ? raw : null;
}

function getConnIdentityKey(conn: WsConn): string {
  if (conn.authUserId) return `u:${conn.authUserId}`;
  if (conn.clientId) return `c:${conn.clientId}`;
  return `s:${conn.id}`;
}

function sendFriendChatHistoryToConn(conn: WsConn | undefined, chatGroupId: string | null | undefined): void {
  if (!conn || !chatGroupId) return;
  const payload = friendChatStore.getHistory(chatGroupId, getConnIdentityKey(conn));
  sendSafe(conn, payload);
}

interface ResolvedFriendChatGathering {
  chatGroupId: string;
  identityKey: string;
  senderName: string;
  recipientConnIds: string[];
}

// 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）:
// メンバー判定・送信者名・宛先は必ずサーバー側 conn.id のみから確定する（クライアント申告は一切信用しない）。
function resolveFriendChatGatheringForConn(connId: string): ResolvedFriendChatGathering | null {
  const conn = conns.get(connId);
  if (!conn) return null;
  const identityKey = getConnIdentityKey(conn);

  // 1. Active match check (must strictly be kind === 'friend' and a non-bot, non-abandoned seat)
  const activeMatchId = connMatch.get(connId);
  if (activeMatchId) {
    const m = matches.get(activeMatchId);
    if (!m || m.kind !== 'friend' || !m.chatGroupId) return null;
    const seatIdx = m.seats.findIndex((s: any) => s.connId === connId && !s.bot && !s.abandoned);
    if (seatIdx < 0) return null;
    const humanSeats = m.seats
      .map((s: any, idx: number) => ({ s, idx }))
      .filter((entry: any) => !entry.s.bot && !entry.s.abandoned);
    const displayNames = resolveGatheringDisplayNames(
      humanSeats.map((entry: any) => ({
        key: String(entry.idx),
        name: entry.s.originalName || entry.s.player?.username || 'ゲスト',
      })),
    );
    const recipientConnIds = humanSeats
      .map((entry: any) => entry.s.connId)
      .filter((cid: unknown): cid is string => typeof cid === 'string' && cid.length > 0);
    return {
      chatGroupId: m.chatGroupId,
      identityKey,
      senderName: displayNames.get(String(seatIdx)) || conn.username || 'ゲスト',
      recipientConnIds,
    };
  }

  // 2. Post-match rematch retention check (mode === 'friend' only)
  for (const group of rematchGroups.values()) {
    if (group.mode !== 'friend' || !group.chatGroupId) continue;
    const activeMembers = group.members.filter(mem => mem.status !== 'left');
    const me = activeMembers.find(mem => mem.connId === connId);
    if (!me) continue;
    const displayNames = resolveGatheringDisplayNames(
      activeMembers.map(mem => ({ key: String(mem.seat), name: mem.username })),
    );
    const recipientConnIds = activeMembers
      .map(mem => mem.connId)
      .filter((cid): cid is string => typeof cid === 'string' && cid.length > 0);
    return {
      chatGroupId: group.chatGroupId,
      identityKey,
      senderName: displayNames.get(String(me.seat)) || conn.username || 'ゲスト',
      recipientConnIds,
    };
  }

  // 3. Friend room waiting lobby check
  for (const room of friendRooms.values()) {
    if (!room.chatGroupId) continue;
    const myIdx = room.players.findIndex((p: any) => p.id === connId && !p.disconnectedAt);
    if (myIdx < 0) continue;
    const displayNames = resolveGatheringDisplayNames(
      room.players.map((p: any, idx: number) => ({ key: String(idx), name: p.username })),
    );
    const recipientConnIds = room.players
      .filter((p: any) => !p.disconnectedAt && typeof p.id === 'string' && p.id.length > 0)
      .map((p: any) => p.id as string);
    return {
      chatGroupId: room.chatGroupId,
      identityKey,
      senderName: displayNames.get(String(myIdx)) || conn.username || 'ゲスト',
      recipientConnIds,
    };
  }

  return null;
}

function notifyAffectedFriendRooms(
  affected: ReturnType<typeof removeConnFromRooms<{ code: string; host: string; players: any[]; chatGroupId?: string | null }>>,
) {
  for (const item of affected) {
    if (item.deleted) {
      if (item.deletedChatGroupId) {
        friendChatStore.deleteThread(item.deletedChatGroupId);
      }
      continue;
    }
    if (!item.room) continue;
    for (const x of item.room.players) {
      if (x.disconnectedAt) continue;
      sendSafe(conns.get(x.id), buildFriendLobbyPayload(item.room, x.id));
    }
  }
}

function findRematchGroupForConn(connId: string | null, uid: string | null): RematchGroup | null {
  for (const group of rematchGroups.values()) {
    const member = findRematchMember(group, { connId, uid });
    if (member && member.status !== 'left') return group;
  }
  return null;
}

function broadcastRematchGroup(group: RematchGroup): void {
  for (const m of group.members) {
    if (!m.connId) continue;
    const c = conns.get(m.connId);
    if (!c) continue;
    const view = serializeRematchView(group, { connId: m.connId, uid: m.authUserId });
    if (view) {
      sendSafe(c, { type: 'rematch-state', rematch: view });
    } else {
      sendSafe(c, { type: 'rematch-cleared' });
    }
  }
}

function leaveAnyRematchGroup(connId: string | null, uid: string | null): void {
  for (const [groupId, group] of rematchGroups.entries()) {
    const member = findRematchMember(group, { connId, uid });
    if (!member || member.status === 'left') continue;
    const prevConn = member.connId ? conns.get(member.connId) : undefined;
    const res = setMemberRematchStatus(group, { connId, uid }, 'left');
    if (prevConn) {
      sendSafe(prevConn, { type: 'rematch-cleared' });
    }
    if (res.activeRemaining === 0) {
      rematchGroups.delete(groupId);
      if (group.mode === 'friend' && group.chatGroupId) {
        friendChatStore.deleteThread(group.chatGroupId);
      }
    } else {
      broadcastRematchGroup(group);
    }
  }
}

function launchRematchFromGroup(group: RematchGroup, readyMembers: RematchMember[]): void {
  rematchGroups.delete(group.groupId);
  const launchedConnIds = new Set(readyMembers.map(m => m.connId).filter(Boolean));
  for (const m of group.members) {
    if (m.connId && !launchedConnIds.has(m.connId)) {
      sendSafe(conns.get(m.connId), { type: 'rematch-cleared' });
    }
  }
  const playersPayload = readyMembers.map(m => {
    const liveConn = m.connId ? conns.get(m.connId) : undefined;
    const latestRating = m.authUserId && store.users[m.authUserId]
      ? store.users[m.authUserId].rating
      : (liveConn?.rating ?? m.rating);
    return {
      id: m.connId!,
      authUserId: m.authUserId,
      clientId: m.clientId || liveConn?.clientId || null,
      username: liveConn?.username || m.username,
      rating: latestRating,
      cosmetics: liveConn?.cosmetics,
    };
  });
  beginOnlineMatch(
    group.mode,
    group.code || '',
    playersPayload,
    group.mode === 'friend' ? (group.chatGroupId ?? null) : null,
  );
}

function requeueRematchGroupIntoRanked(group: RematchGroup): void {
  const readyMembers = getReadyConnectedMembers(group).filter(m => !!m.authUserId && !!m.connId);
  rematchGroups.delete(group.groupId);
  for (const m of group.members) {
    if (m.connId) {
      sendSafe(conns.get(m.connId), { type: 'rematch-cleared' });
    }
  }
  if (readyMembers.length === 0) return;

  for (const m of readyMembers) {
    const liveConn = m.connId ? conns.get(m.connId) : undefined;
    if (!liveConn || !m.authUserId) continue;
    const latestRating = store.users[m.authUserId]?.rating ?? liveConn.rating ?? m.rating;
    upsertRankedQueueEntry(queues.ranked, {
      connId: liveConn.id,
      authUserId: m.authUserId,
      username: liveConn.username || m.username,
      rating: latestRating,
    });
  }
  broadcastRankedQueueStatus();
  broadcastPresence();
  if (queues.ranked.length >= 5) {
    const nextFive = queues.ranked.splice(0, 5);
    beginOnlineMatch('ranked', '', nextFive);
    broadcastRankedQueueStatus();
    broadcastPresence();
  }
}

function getActiveMatchUids(): Set<string> {
  const active = new Set<string>();
  for (const m of matches.values()) {
    if (!m || m.phase === 'result') continue;
    for (const s of m.seats) {
      if (s?.originalUserId && !s.abandoned) active.add(s.originalUserId);
    }
  }
  return active;
}

async function notifyRegisteredPlayersOfRankedJoin(joinerUid: string, joinerName: string, queueCount: number) {
  const queuedUids = new Set(queues.ranked.map(q => q.authUserId));
  const activeMatchUids = getActiveMatchUids();
  const recipients = selectEmailAlertRecipients(Object.values(store.notificationPlayers), {
    joinerUid,
    queuedUids,
    activeMatchUids,
  });
  if (!recipients.length) return;
  const appUrl = lastKnownPublicOrigin || (process.env.APP_URL || '').trim();
  const { sentUids } = await sendRankedQueueAlertEmails({
    recipients,
    joinerName,
    queueCount,
    appUrl,
  });
  if (sentUids.length > 0) {
    const now = Date.now();
    for (const uid of sentUids) {
      if (store.notificationPlayers[uid]) {
        store.notificationPlayers[uid].lastRankedEmailAt = now;
      }
    }
    persistStore();
  }
}

async function sendMatchFoundPushNotifications(matchId: string, seats: any[]) {
  const targetUids = Array.from(
    new Set(seats.map((s: any) => s?.originalUserId).filter((u: any): u is string => typeof u === 'string' && u.length > 0)),
  );
  if (!targetUids.length) return;
  await Promise.all(
    targetUids.map(async uid => {
      const player = store.notificationPlayers[uid];
      if (!player || !player.pushSubscriptions.length) return;
      const result = await sendWebPushToSubscriptions(
        player.pushSubscriptions,
        {
          title: 'Napoleon レート戦 マッチ成立！',
          body: '5人集まりました！タップして対局を開始してください。',
          url: `/?match=${encodeURIComponent(matchId)}`,
          tag: `napoleon-match-${matchId}`,
        },
        vapidKeys,
      );
      pruneExpiredPushEndpoints(uid, result.expiredEndpoints);
    }),
  );
}

function sendSafe(conn: WsConn | undefined, msg: any) {
  if (!conn) return;
  try { conn.send(msg); } catch {}
}

function makeCode() {
  return Math.random().toString(36).slice(2, 7).toUpperCase();
}

function broadcastPresence() {
  const payload = { type: 'presence', count: conns.size, rankedQueue: queues.ranked.length };
  for (const c of conns.values()) sendSafe(c, payload);
}

function broadcastRankedQueueStatus() {
  const count = queues.ranked.length;
  const text = `レートマッチ検索中 · ${count}/5人`;
  for (const q of queues.ranked) {
    if (q.connId) {
      sendSafe(conns.get(q.connId), { type: 'lobby', text, queueCount: count, joinedAt: q.joinedAt });
    }
  }
}

let testSeatRngOverride: ((maxExclusive: number) => number) | null = null;

function beginOnlineMatch(
  kind: 'ranked' | 'friend',
  roomCode: string,
  group: any[],
  inheritedChatGroupId: string | null = null,
  seatRng?: (maxExclusive: number) => number,
) {
  const id = Math.random().toString(36).slice(2, 11).toUpperCase();
  const now = Date.now();
  const chatGroupId = kind === 'friend' ? (inheritedChatGroupId || crypto.randomUUID()) : null;
  if (chatGroupId) {
    friendChatStore.ensureThread(chatGroupId);
  }
  const orderedSeats = group.map(g => {
    const baseName = g.username || 'ゲスト';
    const rawConnId = typeof g.connId !== 'undefined' ? g.connId : g.id;
    const liveConn = rawConnId ? conns.get(rawConnId) : undefined;
    const isBackgrounded = !liveConn;
    return {
      connId: liveConn ? liveConn.id : null,
      originalUserId: g.authUserId || null,
      originalClientId: g.clientId || liveConn?.clientId || null,
      originalName: baseName,
      reconnectToken: crypto.randomBytes(12).toString('hex'),
      player: {
        username: baseName,
        playerId: baseName,
        userId: g.authUserId || null,
        rating: g.rating || 1000,
      },
      bot: isBackgrounded && shouldBotTakeoverOnDisconnect(kind),
      disconnected: isBackgrounded,
      disconnectedAt: isBackgrounded ? now : 0,
      abandoned: false,
      cosmetics: sanitizeEquippedCosmetics(liveConn?.cosmetics ?? g.cosmetics),
      hand: [] as Card[],
      points: 0,
      taken: [] as Card[],
      roundPoints: 0,
    };
  });
  while (orderedSeats.length < 5) {
    const idx = orderedSeats.length;
    orderedSeats.push({
      connId: null,
      originalUserId: null,
      originalClientId: null,
      originalName: `COM ${idx}`,
      reconnectToken: '',
      player: { username: `COM ${idx}`, playerId: `COM ${idx}`, userId: null, rating: 1000 },
      bot: true,
      disconnected: false,
      disconnectedAt: 0,
      abandoned: false,
      cosmetics: { ...EMPTY_EQUIPPED_COSMETICS },
      hand: [],
      points: 0,
      taken: [],
      roundPoints: 0,
    });
  }
  const resolvedSeatRng =
    seatRng ||
    (process.env.NAPOLEON_TEST_SKIP_LISTEN === '1' && testSeatRngOverride
      ? testSeatRngOverride
      : (maxExclusive: number) => crypto.randomInt(maxExclusive));
  const seats = shuffleSeats(orderedSeats, resolvedSeatRng);

  const m: any = {
    id,
    kind,
    code: roomCode,
    chatGroupId,
    seats,
    matchScores: [0, 0, 0, 0, 0],
    bidHistory: [],
    roundTricks: [],
    roundPlayAudit: [] as PlayAuditStep[],
    matchRatingRounds: [] as RoundRatingRecord[],
    matchSeed: null as string | null,
    playoff: false,
    playoffCount: 0,
    appeal: null,
    appealInfo: '',
    allLastConfirm: null,
    nextRoundReady: [false, false, false, false, false],
    botStrategy: normalizeBotStrategy(store.aiTopWeights),
    phase: 'prep',
    round: 1,
    dealSeq: 0,
    mult: 1,
    redraws: 0,
    kitty: [],
    openKitty: [],
    discardedKitty: [],
    trick: [],
    trickNo: 0,
    active: 0,
    auction: null,
    auctionIdleDeadline: 0,
    contract: null,
    deadline: Date.now() + 2500,
    botThinkAt: 0,
    botThinking: false,
    notice: '配札しました。まもなく競りが始まります。',
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    allianceKittyPoints: 0,
    playPools: [TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS],
    turnStartAt: 0,
    lastTrickWinner: null,
    earlyFinish: false,
    result: null,
  };
  matches.set(id, m);
  seats.forEach(s => { if (s.connId) connMatch.set(s.connId, id); });
  const players = seats.map((s, seat) => ({ seat, username: s.player.username, rating: s.player.rating, bot: s.bot }));
  seats.forEach((s, seat) => {
    if (s.connId) {
      const targetConn = conns.get(s.connId);
      sendSafe(targetConn, {
        type: 'matched',
        matchId: id,
        mode: kind,
        code: roomCode || null,
        players,
        seat,
        reconnectToken: s.reconnectToken,
      });
      if (kind === 'friend' && chatGroupId) {
        sendFriendChatHistoryToConn(targetConn, chatGroupId);
      }
    }
  });
  dealOnline(m);
  publishOnline(m);
  if (kind === 'ranked') {
    void sendMatchFoundPushNotifications(id, seats).catch(err => {
      console.warn('[web-push] match notify error:', (err as Error).message);
    });
  }
}

function startOnlineTurnTimer(m: any, seat: number) {
  if (!hasMatchTimeLimit(m.kind)) {
    m.turnStartAt = 0;
    m.deadline = 0;
    return;
  }
  const now = Date.now();
  m.turnStartAt = now;
  const bank = Math.max(0, Number(m.playPools?.[seat] ?? TURN_BANK_SECONDS));
  m.deadline = now + (TURN_FREE_SECONDS + bank) * 1000;
}

function startOnlineAuctionIdleTimer(m: any, now: number = Date.now()) {
  m.auctionIdleDeadline = hasMatchTimeLimit(m.kind) ? now + AUCTION_IDLE_SECONDS * 1000 : 0;
}

function commitOnlineTurnBank(m: any, seat: number) {
  if (!hasMatchTimeLimit(m.kind)) {
    m.turnStartAt = 0;
    return;
  }
  if (seat < 0 || seat >= 5 || m.seats?.[seat]?.bot || !m.turnStartAt) return;
  const elapsedSec = Math.max(0, (Date.now() - m.turnStartAt) / 1000);
  const prevBank = Number(m.playPools?.[seat] ?? TURN_BANK_SECONDS);
  m.playPools[seat] = consumeTurnBank(elapsedSec, TURN_FREE_SECONDS, prevBank);
  m.turnStartAt = 0;
}

function dealOnline(m: any) {
  m.dealSeq = (m.dealSeq || 0) + 1;
  m.lastTrickWinner = null;
  m.botThinkAt = 0;
  m.botThinking = false;
  m.roundTricks = [];
  m.roundPlayAudit = [];
  m.playPools = [TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS, TURN_BANK_SECONDS];
  m.turnStartAt = 0;
  m.auctionIdleDeadline = 0;
  const d = shuffledDeck(m.matchSeed ? `${m.matchSeed}:r${m.round}:d${m.dealSeq}` : undefined);
  m.seats.forEach((s: any) => {
    s.hand = sortHand(d.splice(0, 10));
    s.points = 0;
    s.taken = [];
    s.roundPoints = 0;
  });
  m.startingHands = m.seats.map((s: any) => sortHand(s.hand.slice()));
  m.kitty = d.splice(0, 2);
  m.openKitty = m.kitty.slice();
  m.discardedKitty = [];
  m.trick = [];
  m.trickNo = 0;
  m.earlyFinish = false;
  m.result = null;
  m.contract = null;
  m.auction = null;
  m.allLastConfirm = null;
  m.nextRoundReady = [false, false, false, false, false];
  m.active = 0;
  m.phase = 'prep';
  m.deadline = Date.now() + 2000;
  m.playedCards = [];
  m.voids = [{}, {}, {}, {}, {}];
  m.allianceKittyPoints = 0;
  m.notice = '配札しました。まもなく競りを開始します。';

  const green = m.seats.findIndex((p: any) => !p.hand.some((c: Card) => FACE.includes(c.rank)));
  if (green >= 0 && m.redraws < 5) {
    if (!m.seats[green]?.bot) {
      m.phase = 'green-prompt';
      m.active = green;
      m.deadline = 0;
      m.notice = `${m.seats[green].player.username}の手札に絵札（10・J・Q・K・A）がありません。配り直しますか？`;
      startOnlineTurnTimer(m, green);
      return;
    }
    m.redraws++;
    m.mult = m.mult + 1; // Monotonic!
    m.phase = 'redeal';
    m.notice = `${m.seats[green].player.username}に絵札がないため、倍率${m.mult}倍で配り直します。`;
    m.deadline = Date.now() + 1500;
  }
}

function advanceOnlineFromRoundResult(m: any) {
  if (!m.playoff) {
    m.round++;
    m.playoffCount = 0;
  }
  m.mult = 1;
  m.redraws = 0;
  m.nextRoundReady = [false, false, false, false, false];
  dealOnline(m);
  publishOnline(m);
}

function handleOnlineNextRoundAction(m: any, seat: number) {
  if (!m || m.phase !== 'round-result') return;
  if (m.kind === 'friend') {
    const seatObj = m.seats?.[seat];
    if (!seatObj || seatObj.bot || seatObj.abandoned) return;
    if (!Array.isArray(m.nextRoundReady) || m.nextRoundReady.length !== 5) {
      m.nextRoundReady = [false, false, false, false, false];
    }
    m.nextRoundReady[seat] = !m.nextRoundReady[seat];
    if (evaluateFriendNextRoundReady(m.seats, m.nextRoundReady).allReady) {
      advanceOnlineFromRoundResult(m);
    } else {
      publishOnline(m);
    }
  } else {
    m.deadline = Date.now();
  }
}

function serializeOnlineViewForSeat(m: any, viewerSeat: number) {
  const c = m.contract;
  const viewerHand = (m.seats[viewerSeat]?.hand || []) as Card[];
  const viewerHoldsCall = !!(c?.call && viewerHand.some((x: Card) => x.id === c.call.id));
  const isRoundSettled = m.phase === 'round-result' || m.phase === 'result';
  const isKittyPublicPhase = ['play', 'trick-end', 'round-result', 'result'].includes(m.phase);
  const safeContract = c
    ? buildViewerSafeContract({
        contract: c,
        viewerSeat,
        viewerHand,
        phase: m.phase,
        round: m.round,
        mult: m.mult,
        matchScores: m.matchScores,
        deputyRevealId: resolveDeputyRevealIdForView(c, m.seats),
      })
    : null;
  return {
    matchId: m.id,
    mode: m.kind,
    code: m.code,
    phase: m.phase,
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
    bidHistory: m.bidHistory,
    playoff: !!m.playoff,
    playoffCount: m.playoffCount || 0,
    appeal: m.appeal,
    appealInfo: m.appealInfo || '',
    allLastConfirm: m.allLastConfirm || null,
    nextRoundReady: buildFriendNextRoundReadyView(m.kind, m.phase, m.seats, m.nextRoundReady),
    lastTrickWinner: m.lastTrickWinner ?? null,
    notice: m.notice,
    active: m.active,
    allianceKittyPoints: (isKittyPublicPhase || (c && c.nap === viewerSeat)) ? (m.allianceKittyPoints || 0) : 0,
    players: m.seats.map((p: any, seat: number) => ({
      seat,
      name: p.player.username,
      rating: p.player.rating,
      bot: p.bot,
      disconnected: !!p.disconnected,
      abandoned: !!p.abandoned,
      cosmetics: toPublicPlayerCosmetics(p.cosmetics, !!p.bot),
      handCount: p.hand.length,
      points: p.points,
      takenFaceCards: sortFaceCards(p.taken || []),
      approved: m.phase === 'auction' && m.auction ? !!m.auction.approved[seat] : false,
      role: c
        ? (c.nap === seat
          ? 'ナポレオン'
          : (!c.revealedCall && !isRoundSettled)
            ? (seat === viewerSeat && viewerHoldsCall ? '副官(秘密)' : '')
            : (!c.solo && c.deputy === seat)
              ? '副官'
              : '連合軍')
        : '',
    })),
    playedCards: (m.playedCards || []).map((pc: any) => ({ id: pc.id, suit: pc.suit, rank: pc.rank })),
    kitty: ['auction', 'appeal-offer', 'appeal-response'].includes(m.phase) ? m.kitty : [],
    openKitty: m.openKitty || [],
    discardedKitty: (c && c.nap === viewerSeat && ['discard', 'call', 'play', 'trick-end'].includes(m.phase))
      ? (m.discardedKitty || [])
      : [],
    soloForced: (c && c.nap === viewerSeat && m.phase === 'call')
      ? isOnlineSoloForced(m.matchScores, m.mult, m.round, viewerSeat)
      : false,
    canDeclareWin: (
      m.phase === 'play' &&
      m.active === viewerSeat &&
      !m.seats[viewerSeat]?.bot &&
      Array.isArray(m.trick) &&
      m.trick.length === 0 &&
      !!c
    )
      ? canDeclareWin(buildOnlineDeclareWinCtx(m, viewerSeat))
      : false,
    revealedKitty: (isKittyPublicPhase && m.discardedKitty)
      ? sortFaceCards(m.discardedKitty.filter((k: Card) => FACE.includes(k.rank)))
      : [],
    voids: (m.voids || [{}, {}, {}, {}, {}]).map((v: any) => ({ ...v })),
    auction: m.auction ? {
      high: m.auction.high,
      active: m.auction.active,
      approved: m.auction.approved,
      minBid: m.auction.minBid,
      requiredBidSeat: m.auction.requiredBidSeat,
      needsHumanConfirm: !!m.auction.needsHumanConfirm,
      lastBidSeat: typeof m.auction.lastBidSeat === 'number' ? m.auction.lastBidSeat : -1,
      bidLockMs: (typeof m.auction.bidLockUntil === 'number' && m.auction.bidLockUntil > Date.now())
        ? (m.auction.bidLockUntil - Date.now())
        : 0,
    } : null,
    contract: safeContract,
    trick: m.trick,
    trickNo: m.trickNo,
    dealSeq: m.dealSeq || 0,
    auctionIdleDeadline: (hasMatchTimeLimit(m.kind) && m.phase === 'auction' && m.auction && m.auction.high.num < 13)
      ? (m.auctionIdleDeadline || 0)
      : 0,
    turnTimer: (
      hasMatchTimeLimit(m.kind) &&
      m.active >= 0 &&
      !m.seats[m.active]?.bot &&
      m.turnStartAt > 0 &&
      ['green-prompt', 'auction', 'appeal-offer', 'appeal-response', 'discard', 'call', 'play'].includes(m.phase)
    )
      ? {
          seat: m.active,
          startedAt: m.turnStartAt,
          freeSec: TURN_FREE_SECONDS,
          bankSec: Number(m.playPools?.[m.active] ?? TURN_BANK_SECONDS),
        }
      : null,
    deadline: m.deadline,
    result: m.result || null,
    matchRatingRounds: Array.isArray(m.matchRatingRounds) ? m.matchRatingRounds : [],
  };
}

function publishOnline(m: any) {
  for (let seat = 0; seat < 5; seat++) {
    const p = m.seats[seat];
    if (!p.connId) continue;
    const c = conns.get(p.connId);
    if (!c) continue;
    sendSafe(c, { type: 'game-state', state: serializeOnlineViewForSeat(m, seat), you: seat });
    const legal = m.phase === 'play' && m.active === seat ? legalCardsFor(p.hand, m.trick, m.trickNo).map(x => x.id) : [];
    sendSafe(c, { type: 'private-hand', hand: p.hand, legal });
  }
}

function scheduleOnlineAuctionBots(m: any, excludeSeat = -1) {
  if (!m.auction) return;
  const now = Date.now();
  const lockWait = Math.max(0, (m.auction.bidLockUntil || 0) - now);
  if (!m.auction.botAt) m.auction.botAt = [0, 0, 0, 0, 0];
  if (!m.auction.botSeen) m.auction.botSeen = [-1, -1, -1, -1, -1];
  const roundRealBids = (m.bidHistory || []).filter((b: any) => b.round === m.round && Number(b.num) >= 13);
  const lastRoundBid = roundRealBids.length > 0 ? roundRealBids[roundRealBids.length - 1] : null;
  const activeAppealSeat =
    lastRoundBid &&
    (lastRoundBid.intent === 'ROLE_APPEAL' || lastRoundBid.action === 'ROLE_APPEAL') &&
    m.seats[lastRoundBid.seat]?.bot &&
    !m.auction.approved?.[lastRoundBid.seat]
      ? lastRoundBid.seat
      : -1;
  for (const s of m.auction.active) {
    if (s === excludeSeat || !m.seats[s]?.bot || m.auction.approved?.[s]) continue;
    if (s === activeAppealSeat) {
      m.auction.botAt[s] = now + 650 + COM_AUCTION_EXTRA_DELAY_MS;
      continue;
    }
    const delay = 700 + COM_AUCTION_EXTRA_DELAY_MS + Math.floor(Math.random() * 1400);
    const appealYield = activeAppealSeat >= 0 ? Math.max(lockWait + 1100, delay) : delay;
    m.auction.botAt[s] = now + Math.max(appealYield, lockWait + 150);
  }
}

function onlineValidBid(m: any, n: number, s: BidSuit): boolean {
  const h = m.auction.high;
  return Number.isInteger(n) && n >= (m.auction.minBid || 13) && n <= 20 && (SUITS.includes(s as Suit) || s === 'NT') && (n > h.num || (n === h.num && SV[s] > (SV[h.suit] || 0)));
}

function onlineAuctionDone(m: any, seat: number, customRedealNotice?: string) {
  m.auctionIdleDeadline = 0;
  let allLastForcedPrefix = '';
  if (seat < 0 || m.auction.high.num < 13) {
    if (m.round >= 10) {
      const rule = finalAuctionRule(m.matchScores, m.mult);
      const reqSeat = m.auction.requiredBidSeat;
      seat = resolveOnlineAllLastForcedSeat({ requiredBidSeat: reqSeat, bottomSeat: rule.bottomSeat });
      m.auction.requiredBidSeat = null;
      m.auction.high = { num: m.auction.minBid || 13, suit: strongestSuit(m.seats[seat].hand), player: seat, solo: false };
      allLastForcedPrefix = `${buildOnlineAllLastForcedNotice({
        requiredBidSeat: reqSeat,
        forcedSeatName: m.seats[seat].player.username,
        customNotice: customRedealNotice,
      })} `;
    } else {
      m.notice = customRedealNotice || '全員見送りのため配り直します。';
      m.phase = 'redeal';
      m.deadline = Date.now() + 1400;
      publishOnline(m);
      return;
    }
  }
  if (m.auction) m.auction.requiredBidSeat = null;
  m.contract = {
    nap: seat,
    num: m.auction.high.num,
    bidNum: m.auction.high.num,
    effectiveNum: m.auction.high.num,
    suit: m.auction.high.suit,
    deputy: -1,
    call: null,
    solo: false,
    revealedCall: false,
  };
  m.openKitty = m.kitty.slice();
  m.seats[seat].hand.push(...m.kitty);
  m.kitty = [];
  sortHand(m.seats[seat].hand);
  m.phase = 'discard';
  m.active = seat;
  startOnlineTurnTimer(m, seat);
  m.botThinkAt = 0;
  m.notice = `${allLastForcedPrefix}${m.seats[seat].player.username}が${m.contract.num}${m.contract.suit}で立ちました。2枚を捨ててください。`;
  publishOnline(m);
}

function onlineDoBid(m: any, seat: number, n: number, s: BidSuit, _solo = false, intent?: string) {
  if (m.phase !== 'auction' || !m.auction.active.includes(seat)) return;
  if (m.auction.requiredBidSeat !== null && m.auction.requiredBidSeat !== seat) return;
  if (m.auction.approved?.[seat] && intent !== 'forced-stand') return;
  const now = Date.now();
  if (isAuctionBidLocked(m.auction, seat, now)) return;
  const myRoundBids = (m.bidHistory || []).filter((b: any) => b.round === m.round && b.seat === seat && Number(b.num) >= 13);
  const lastMyBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
  const bidKind = classifyAuctionBid(m.auction, seat, n, s, lastMyBid);
  if (bidKind === 'invalid') return;
  const isRoleAppealStep = intent === 'ROLE_APPEAL';
  if (bidKind === 'signal') {
    m.bidHistory.push({
      round: m.round,
      seat,
      num: n,
      suit: s,
      action: isRoleAppealStep ? 'ROLE_APPEAL' : 'signal',
      ...(intent ? { intent } : {}),
      solo: false,
      signal: true,
    });
    if (m.bidHistory.length > 50) m.bidHistory.shift();
    m.auction.bidLockUntil = now + AUCTION_BID_COOLDOWN_MS;
    m.auction.lastBidSeat = seat;
    m.auction.version++;
    m.auction.approved[seat] = !!m.seats[seat]?.bot && !isRoleAppealStep;
    m.auction.needsHumanConfirm = false;
    m.active = -1;
    m.turnStartAt = 0;
    m.deadline = 0;
    const highOwner = m.auction.high.player >= 0 ? (m.seats[m.auction.high.player]?.player?.username || '') : '';
    m.notice = isRoleAppealStep
      ? `${m.seats[seat].player.username}が ${n}${s} で役札アピール（現在の立ちは ${highOwner} ${m.auction.high.num}${m.auction.high.suit}）`
      : `${m.seats[seat].player.username}が ${n}${s} をアピール宣言（現在の立ちは ${highOwner} ${m.auction.high.num}${m.auction.high.suit}）`;
    scheduleOnlineAuctionBots(m, isRoleAppealStep ? -1 : seat);
    publishOnline(m);
    return;
  }
  m.auctionIdleDeadline = 0;
  const prevHighPlayer = m.auction.high.player;
  m.bidHistory.push({
    round: m.round,
    seat,
    num: n,
    suit: s,
    action: intent || 'bid',
    ...(intent ? { intent } : {}),
    solo: false,
  });
  if (m.bidHistory.length > 50) m.bidHistory.shift();
  m.auction.high = { num: n, suit: s, player: seat, solo: false };
  m.auction.bidLockUntil = now + AUCTION_BID_COOLDOWN_MS;
  m.auction.lastBidSeat = seat;
  if (m.auction.requiredBidSeat === seat) m.auction.requiredBidSeat = null;
  m.auction.version++;
  // Preserve non-bidders' approvals; if a previous highest bidder was displaced, return them to 検討中
  if (prevHighPlayer >= 0 && prevHighPlayer !== seat) {
    m.auction.approved[prevHighPlayer] = false;
  }
  // Completed bot bids auto-approve; ROLE_APPEAL stays unapproved until the bot emits its final step
  m.auction.approved[seat] = !!m.seats[seat]?.bot && !isRoleAppealStep;
  m.auction.needsHumanConfirm = false;
  m.active = -1;
  m.turnStartAt = 0;
  m.deadline = 0;
  m.notice = `${m.seats[seat].player.username}が ${n}${s} を宣言`;
  if (n === 20 && s === 'NT') {
    onlineAuctionDone(m, seat);
    return;
  }
  if (m.auction.active.every((sIdx: number) => m.auction.approved[sIdx])) {
    onlineAuctionDone(m, seat);
    return;
  }
  const othersAllApproved = m.auction.active.every((other: number) => other === seat || m.auction.approved[other]);
  if (othersAllApproved && !m.seats[seat].bot) {
    m.active = seat;
    startOnlineTurnTimer(m, seat);
    m.notice = `${m.seats[seat].player.username}が ${n}${s} を宣言（他全員承認済み・承認で確定）`;
    publishOnline(m);
    return;
  }
  scheduleOnlineAuctionBots(m, isRoleAppealStep ? -1 : seat);
  publishOnline(m);
}

function onlineDoApprove(m: any, seat: number) {
  if (m.phase !== 'auction' || !m.auction.active.includes(seat)) return;
  if (m.auction.requiredBidSeat === seat && m.auction.high.num < 13) return;
  if (m.auction.approved[seat]) return;
  if (m.active === seat && m.turnStartAt > 0) {
    commitOnlineTurnBank(m, seat);
  }
  m.auction.approved[seat] = true;
  m.auction.needsHumanConfirm = false;
  m.bidHistory.push({ round: m.round, seat, num: 0, suit: 'PASS', action: 'approve' });
  if (m.bidHistory.length > 50) m.bidHistory.shift();
  m.notice = `${m.seats[seat].player.username}が承認`;

  const allApproved = m.auction.active.every((s: number) => m.auction.approved[s]);
  if (allApproved) {
    m.active = -1;
    m.turnStartAt = 0;
    m.deadline = 0;
    onlineAuctionDone(m, m.auction.high.player);
    return;
  }

  const highPlayer = m.auction.high.player;
  const waitingOnlyForHumanBidder =
    highPlayer >= 0 &&
    !m.seats[highPlayer]?.bot &&
    !m.auction.approved[highPlayer] &&
    m.auction.active.every((s: number) => s === highPlayer || m.auction.approved[s]);
  if (waitingOnlyForHumanBidder) {
    m.active = highPlayer;
    startOnlineTurnTimer(m, highPlayer);
    m.notice = `${m.seats[seat].player.username}が承認（${m.seats[highPlayer].player.username}の承認で確定）`;
  } else {
    m.active = -1;
    m.turnStartAt = 0;
    m.deadline = 0;
  }
  publishOnline(m);
}

function onlineDiscard(m: any, seat: number, ids: string[]) {
  if (m.phase !== 'discard' || m.active !== seat || !Array.isArray(ids) || ids.length !== 2 || new Set(ids).size !== 2) return;
  const h = m.seats[seat].hand as Card[];
  if (ids.some(id => !h.some(c => c.id === id))) return;
  commitOnlineTurnBank(m, seat);
  const removed = h.filter(c => ids.includes(c.id));
  m.seats[seat].hand = sortHand(h.filter(c => !ids.includes(c.id)));
  m.startingHands = m.seats.map((s: any) => sortHand((s.hand as Card[]).slice()));
  m.allianceKittyPoints += removed.filter(c => FACE.includes(c.rank)).length;
  m.discardedKitty = removed;
  m.phase = 'call';
  m.active = seat;
  startOnlineTurnTimer(m, seat);
  m.notice = '副官を指名してください。';
  publishOnline(m);
}

function onlineReturnToDiscard(m: any, seat: number) {
  if (m.phase !== 'call' || m.active !== seat || m.contract?.nap !== seat) return;
  commitOnlineTurnBank(m, seat);
  m.seats[seat].hand = sortHand([...(m.seats[seat].hand || []), ...(m.discardedKitty || [])]);
  m.discardedKitty = [];
  m.allianceKittyPoints = 0;
  m.phase = 'discard';
  m.active = seat;
  startOnlineTurnTimer(m, seat);
  m.notice = `${m.seats[seat].player.username}が捨て札選択に戻りました。2枚を捨ててください。`;
  publishOnline(m);
}

function onlineReturnToAuction(m: any, seat: number) {
  if ((m.phase !== 'discard' && m.phase !== 'call') || m.active !== seat || m.contract?.nap !== seat || !m.auction) return;
  commitOnlineTurnBank(m, seat);
  const pool12: Card[] = m.phase === 'call'
    ? [...(m.seats[seat].hand || []), ...(m.discardedKitty || [])]
    : [...(m.seats[seat].hand || [])];
  const openK: Card[] = Array.isArray(m.openKitty) ? m.openKitty : [];
  const hasOpenPair = openK.length === 2 && openK.every(oc => pool12.some(c => c.id === oc.id));
  const restoredKitty = hasOpenPair ? openK.slice() : pool12.slice(-2);
  const kittyIds = new Set(restoredKitty.map(c => c.id));
  m.seats[seat].hand = sortHand(pool12.filter(c => !kittyIds.has(c.id)));
  m.startingHands = m.seats.map((s: any) => sortHand((s.hand as Card[]).slice()));
  m.kitty = restoredKitty;
  m.discardedKitty = [];
  m.allianceKittyPoints = 0;
  m.contract = null;
  m.auction.approved[seat] = false;
  m.auction.needsHumanConfirm = false;
  m.auction.version++;
  m.phase = 'auction';
  m.auctionIdleDeadline = 0;
  const othersAllApproved = m.auction.active.every((other: number) => other === seat || m.auction.approved[other]);
  if (othersAllApproved && !m.seats[seat]?.bot) {
    m.active = seat;
    startOnlineTurnTimer(m, seat);
  } else {
    m.active = -1;
    m.turnStartAt = 0;
    m.deadline = 0;
    scheduleOnlineAuctionBots(m, seat);
  }
  m.notice = `${m.seats[seat].player.username}が競りに戻りました（現在の立ち：${m.auction.high.num}${m.auction.high.suit}）。`;
  publishOnline(m);
}

function onlineCallCard(m: any, seat: number, suit: Suit, rank: Rank) {
  if (m.phase !== 'call' || m.active !== seat || !SUITS.includes(suit) || !RANKS.includes(rank)) return;
  const card: Card = { suit, rank, id: `${suit}${rank}` };
  const callCheck = validateOnlineDeputyCall({
    cardId: card.id,
    discardedKittyIds: (m.discardedKitty || []).map((x: Card) => x.id),
    ownHandIds: (m.seats[seat].hand || []).map((c: Card) => c.id),
    soloForced: isOnlineSoloForced(m.matchScores, m.mult, m.round, seat),
  });
  if (!callCheck.ok) {
    if (!m.seats[seat]?.bot && m.seats[seat]?.connId) {
      sendSafe(conns.get(m.seats[seat].connId), { type: 'room-error', message: callCheck.message });
    }
    return;
  }
  commitOnlineTurnBank(m, seat);
  const solo = callCheck.solo;
  let deputy = seat;
  if (!solo) {
    const idx = m.seats.findIndex((s: any, i: number) => i !== seat && s.hand.some((c: Card) => c.id === card.id));
    deputy = idx >= 0 ? idx : seat;
  }
  const bidNum = resolveContractBidNum(m.contract);
  const effectiveNum = resolveAllLastEffectiveBid({
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
    napSeat: seat,
    deputySeat: deputy,
    solo,
    bidNum,
  });
  m.contract.num = bidNum;
  m.contract.bidNum = bidNum;
  m.contract.effectiveNum = effectiveNum;
  m.contract.call = card;
  m.contract.solo = solo;
  m.contract.deputy = deputy;
  m.contract.revealedCall = false;
  m.phase = 'play';
  m.trick = [];
  m.trickNo = 0;
  m.active = m.contract.nap;
  startOnlineTurnTimer(m, m.active);
  m.notice = `指名札は ${card.id}。${m.seats[m.active].player.username}の先攻です。`;
  publishOnline(m);
}

function onlinePlayCard(m: any, seat: number, id: string) {
  if (m.phase !== 'play' || m.active !== seat) return;
  const legal = legalCardsFor(m.seats[seat].hand, m.trick, m.trickNo);
  const card = legal.find(x => x.id === id);
  if (!card) return;
  commitOnlineTurnBank(m, seat);

  const seenBefore = new Set<string>();
  for (const c of m.playedCards || []) seenBefore.add(c.id);
  for (const c of m.discardedKitty || []) seenBefore.add(c.id);
  for (const c of m.seats[seat].hand || []) seenBefore.add(c.id);
  const unseenCardIdsBefore = ALL_52_CARD_IDS.filter(cid => !seenBefore.has(cid));
  const napSeat = m.contract.nap;
  const depSeat = m.contract.solo ? -1 : m.contract.deputy;
  const napPointsBefore = (m.seats[napSeat]?.points || 0) + (depSeat >= 0 ? (m.seats[depSeat]?.points || 0) : 0);
  const alliancePointsBefore = m.seats.reduce(
    (sum: number, p: any, i: number) => sum + (i !== napSeat && (m.contract.solo || i !== depSeat) ? (p.points || 0) : 0),
    0,
  ) + (m.allianceKittyPoints || 0);
  if (!Array.isArray(m.roundPlayAudit)) m.roundPlayAudit = [];
  m.roundPlayAudit.push({
    trickNo: m.trickNo,
    turnIndex: m.trick.length,
    seat,
    card,
    legal: legal.slice(),
    trickBefore: m.trick.map((t: TrickEntry) => ({ seat: t.seat, card: t.card })),
    revealedCallBefore: Boolean(m.contract.revealedCall),
    unseenCardIdsBefore,
    napPointsBefore,
    alliancePointsBefore,
  });

  m.seats[seat].hand = m.seats[seat].hand.filter((x: Card) => x.id !== id);
  m.trick.push({ seat, card });
  m.playedCards.push({ ...card, seat });
  if (m.trick.length > 1) {
    const ledSuit = m.trick[0].card.suit;
    if (card.suit !== ledSuit) m.voids[seat][ledSuit] = true;
  }
  const revealedNow = m.contract.call?.id === card.id && !m.contract.revealedCall;
  if (revealedNow) {
    m.contract.revealedCall = true;
    const effectiveNum = resolveContractEffectiveNum(m.contract, m.round, m.mult, m.matchScores);
    m.contract.bidNum = resolveContractBidNum(m.contract);
    m.contract.effectiveNum = effectiveNum;
    m.contract.num = effectiveNum;
  }

  if (m.trick.length < 5) {
    m.active = (seat + 1) % 5; // Clockwise
    startOnlineTurnTimer(m, m.active);
    m.notice = revealedNow
      ? `${card.id} 公開！${m.contract.solo ? '独り立ち' : '副官'}が判明しました（宣言 ${m.contract.num}${m.contract.suit}）。${m.seats[m.active].player.username}の手番です。`
      : `${m.seats[m.active].player.username}の手番です。`;
    publishOnline(m);
    return;
  }

  const w = winningEntry(m.contract, m.trickNo, m.trick)!;
  const taken = m.trick.filter((x: TrickEntry) => FACE.includes(x.card.rank)).map((x: TrickEntry) => x.card);
  m.seats[w.seat].points += taken.length;
  m.seats[w.seat].taken = sortFaceCards([...m.seats[w.seat].taken, ...taken]);
  m.seats[w.seat].roundPoints += taken.length;
  if (!Array.isArray(m.roundTricks)) m.roundTricks = [];
  m.roundTricks.push({
    trickNo: m.trickNo,
    winner: w.seat,
    leadSuit: m.trick[0].card.suit,
    winSuit: w.card.suit,
    faceCount: taken.length,
    plays: m.trick.map((t: TrickEntry) => ({ seat: t.seat, card: t.card })),
  });
  m.lastTrickWinner = w.seat;
  m.active = w.seat;

  m.earlyFinish = evaluateRoundEarlyFinish({
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
    contract: m.contract,
    playerPoints: m.seats.map((s: any) => s.points || 0),
    allianceKittyPoints: m.allianceKittyPoints || 0,
    voids: m.voids,
    playerHandCounts: m.seats.map((s: any) => (s.hand || []).length),
  });

  m.phase = 'trick-end';
  m.deadline = Date.now() + 1400;
  m.notice = revealedNow
    ? `${card.id} 公開（宣言 ${m.contract.num}${m.contract.suit}）！${m.seats[w.seat].player.username}がトリックを取りました。`
    : `${m.seats[w.seat].player.username}がトリックを取りました。`;
  publishOnline(m);
}

function onlineFinishRound(m: any) {
  const finalNum = resolveContractEffectiveNum(m.contract, m.round, m.mult, m.matchScores);
  m.contract.bidNum = resolveContractBidNum(m.contract);
  m.contract.effectiveNum = finalNum;
  m.contract.num = finalNum;
  const c = m.contract;
  const nap = c.nap;
  const team = c.solo ? [nap] : Array.from(new Set([nap, c.deputy]));
  const points = team.reduce((n: number, i: number) => n + m.seats[i].points, 0);
  const made = points >= c.num && (c.num === 20 || points < 20);
  const unit = Math.max(0, c.num - 12) * m.mult * (m.round >= 10 ? 2 : 1);
  const sign = made ? 1 : -1;
  const sc = [0, 0, 0, 0, 0];
  sc[nap] = sign * unit * (c.solo ? 4 : 2);
  if (c.solo) { for (let i = 0; i < 5; i++) if (i !== nap) sc[i] = -sign * unit; }
  else { sc[c.deputy] = sign * unit; for (let i = 0; i < 5; i++) if (i !== nap && i !== c.deputy) sc[i] = -sign * unit; }
  for (let i = 0; i < 5; i++) m.matchScores[i] += sc[i];

  const finalRule = m.round >= 10 ? finalAuctionRule(m.matchScores, m.mult) : null;
  const lowestScoreAfter = finalRule ? m.matchScores[finalRule.bottomSeat] : 0;
  const isBottomTiedAfter = !!(finalRule && lowestScoreAfter === m.matchScores[finalRule.fourthSeat]);
  const replayAllLast = !!(m.round >= 10 && isBottomTiedAfter);
  let lastRound = m.round >= 10 && !replayAllLast;
  let forceBreak = false;
  if (replayAllLast) {
    m.playoff = true;
    m.playoffCount = (m.playoffCount || 0) + 1;
    if (m.playoffCount >= PLAYOFF_MAX_ITERATIONS) { forceBreak = true; lastRound = true; }
  } else if (m.playoff && m.round >= 10) {
    m.playoff = false;
  }

  const abandonedSeats = resolveAbandonedSeatsForMatch(m.kind, m.seats);
  const allTakeLoss = c.num < 20 && points === 20;
  const roundDeclarationDeltas = computeHighBidBonusDeltas({
    nap,
    deputy: c.solo ? nap : c.deputy,
    solo: !!c.solo,
    bid: c.num,
    made,
    allTakeLoss,
  });
  const blunderResult = detectRoundBlunders({
    round: m.round,
    contract: c,
    made,
    steps: Array.isArray(m.roundPlayAudit) ? m.roundPlayAudit : [],
    endingHands: m.seats.map((s: any) => Array.isArray(s.hand) ? s.hand : []),
    discardedKitty: Array.isArray(m.discardedKitty) ? m.discardedKitty : [],
  });
  if (!Array.isArray(m.matchRatingRounds)) m.matchRatingRounds = [];
  m.matchRatingRounds.push({
    round: m.round,
    nap,
    deputy: c.solo ? nap : c.deputy,
    solo: !!c.solo,
    bid: c.num,
    suit: c.suit,
    made,
    points,
    allTakeLoss,
    mult: m.mult,
    scoreChanges: sc.slice(),
    allLastReplay: replayAllLast,
    declarationDeltas: roundDeclarationDeltas,
    blunderDeltas: blunderResult.deltas,
    blunders: blunderResult.events,
  });
  const rankingResult = computeExternalMatchRating(m.matchScores, abandonedSeats, {
    forceBreakTie: forceBreak,
    rounds: m.matchRatingRounds,
  });
  const trickStats = summarizeRoundTricks(Array.isArray(m.roundTricks) ? m.roundTricks : []);
  if (!Array.isArray(m.matchRoundSummaries)) m.matchRoundSummaries = [];
  m.matchRoundSummaries.push({
    round: m.round,
    dealSeq: Number(m.dealSeq) || 0,
    nap,
    deputy: c.solo ? nap : c.deputy,
    bid: c.num,
    suit: c.suit,
    solo: !!c.solo,
    made,
    points,
    playerPoints: m.seats.map((s: any) => s.points || 0),
    tricksWonBySeat: trickStats.tricksWonBySeat,
    totalTricks: trickStats.totalTricks,
    tricksByWinSuitBySeat: trickStats.tricksByWinSuitBySeat,
    tricksByLeadSuitBySeat: trickStats.tricksByLeadSuitBySeat,
  });
  const playedIdSet = new Set((m.playedCards || []).map((pc: any) => pc.id));
  const roundHands = m.kind === 'friend'
    ? m.seats.map((s: any, seat: number) => {
        const role = seat === nap ? 'ナポレオン' : !c.solo && seat === c.deputy ? '副官' : '連合軍';
        const baseHand: Card[] =
          Array.isArray(m.startingHands?.[seat]) && m.startingHands[seat].length > 0
            ? m.startingHands[seat]
            : sortHand([
                ...(m.playedCards || []).filter((pc: any) => pc.seat === seat).map((pc: any) => ({ suit: pc.suit, rank: pc.rank, id: pc.id })),
                ...(Array.isArray(s.hand) ? s.hand : []),
              ]);
        return {
          seat,
          role,
          cards: baseHand.map((card: Card) => ({ ...card, played: playedIdSet.has(card.id) })),
        };
      })
    : undefined;
  const roundTrickLogs: RoundTrickLog[] | undefined = m.kind === 'friend' && Array.isArray(m.roundTricks)
    ? m.roundTricks.map((t: any) => ({
        trickNo: t.trickNo,
        leadSeat: t.plays?.[0]?.seat ?? t.winner,
        winner: t.winner,
        leadSuit: t.leadSuit,
        winSuit: t.winSuit,
        faceCount: t.faceCount,
        plays: Array.isArray(t.plays) ? t.plays.map((p: TrickEntry) => ({ seat: p.seat, card: p.card })) : [],
      }))
    : undefined;
  m.result = {
    round: m.round, made, points, bid: c.num, suit: c.suit, solo: !!c.solo, stake: unit, mult: m.mult,
    nap,
    deputy: c.solo ? nap : c.deputy,
    allianceKittyPoints: m.allianceKittyPoints || 0,
    scoreChanges: sc.map((delta, seat) => ({ seat, delta, role: seat === nap ? 'ナポレオン' : !c.solo && seat === c.deputy ? '副官' : '連合軍' })),
    matchScores: m.matchScores.slice(),
    playerPoints: m.seats.map((s: any) => s.points || 0),
    tricksWonBySeat: trickStats.tricksWonBySeat,
    tricksByWinSuitBySeat: trickStats.tricksByWinSuitBySeat,
    tricksByLeadSuitBySeat: trickStats.tricksByLeadSuitBySeat,
    totalTricks: trickStats.totalTricks,
    placements: rankingResult.map(r => r.placement),
    allTakeLoss,
    allLastReplay: replayAllLast,
    playoff: !!m.playoff,
    declarationDeltas: roundDeclarationDeltas,
    blunderDeltas: blunderResult.deltas,
    blunders: blunderResult.events,
    ratingChanges: rankingResult,
    ...(roundHands ? { roundHands } : {}),
    ...(roundTrickLogs ? { roundTrickLogs } : {}),
    ...(lastRound ? { matchRounds: m.matchRoundSummaries } : {}),
  };
  m.nextRoundReady = [false, false, false, false, false];
  m.phase = lastRound ? 'result' : 'round-result';
  m.deadline = lastRound ? 0 : m.kind === 'friend' ? 0 : Date.now() + 6500;
  m.notice = lastRound
    ? '対局終了'
    : allTakeLoss
      ? `20点全取りによりナポレオン側負け（宣言 ${c.num}）`
      : made
        ? `ナポレオン側が ${points} 点を獲得（宣言 ${c.num}）`
        : `連合側の勝ち（ナポレオン側 ${points} / 宣言 ${c.num}）`;

  // Internal COM self-learning from completed online rounds containing bots
  if (internalSelfLearnEnabled && m.seats.some((s: any) => s.bot)) {
    const botBlunders = blunderResult.events.filter(ev => Boolean(m.seats[ev.seat]?.bot)).length;
    store.aiTopWeights = normalizeBotStrategy(evolveWeightsFromRound(store.aiTopWeights, {
      suit: c.suit,
      bid: Number(c.num) || 13,
      points,
      made,
      solo: Boolean(c.solo),
      napIsBot: Boolean(m.seats[nap]?.bot),
      deputyIsBot: !c.solo && Boolean(m.seats[c.deputy]?.bot),
      blunderCount: botBlunders,
    }));
    m.botStrategy = store.aiTopWeights;
    persistStore();
  }

  if (lastRound && m.kind === 'ranked') {
    m.seats.forEach((s: any, seat: number) => {
      const uid = s.player?.userId || s.originalUserId;
      if (uid && store.users[uid]) {
        const u = store.users[uid];
        const ch = rankingResult[seat];
        u.games += 1;
        if (ch.placement === 1) u.wins += 1;
        u.rating = Math.max(100, Math.round((u.rating + ch.delta) * 10) / 10);
      }
    });
    persistStore();
  }
  publishOnline(m);
  if (lastRound) {
    completedMatches.set(m.id, {
      match: m,
      expiresAt: Date.now() + 5 * 60_000,
      deliveredSeats: new Set<number>(),
    });
    pruneCompletedMatches(completedMatches);
    const rematchGroup = createRematchGroup({
      groupId: m.id,
      sourceMatchId: m.id,
      mode: m.kind === 'ranked' ? 'ranked' : 'friend',
      code: m.code || null,
      chatGroupId: m.kind === 'friend' ? (m.chatGroupId ?? null) : null,
      seats: m.seats.map((s: any, seatIdx: number) => ({
        seat: seatIdx,
        connId: s.connId || null,
        authUserId: s.originalUserId || s.player?.userId || null,
        clientId: s.originalClientId || null,
        username: s.originalName || s.player?.username || `P${seatIdx + 1}`,
        rating: s.player?.rating || 1000,
        bot: !!s.bot,
        abandoned: !!s.abandoned,
      })),
    });
    matches.delete(m.id);
    for (const s of m.seats) if (s.connId) connMatch.delete(s.connId);
    if (rematchGroup) {
      rematchGroups.set(rematchGroup.groupId, rematchGroup);
      broadcastRematchGroup(rematchGroup);
    } else if (m.kind === 'friend' && m.chatGroupId) {
      friendChatStore.deleteThread(m.chatGroupId);
    }
  }
}

function runOnlineBotAuctionSeat(m: any, seat: number) {
  if (m.phase !== 'auction' || !m.auction || m.auction.needsHumanConfirm) return;
  if (!m.seats[seat]?.bot || !m.auction.active.includes(seat) || m.auction.approved[seat]) return;
  if (!m.auction.botPending) m.auction.botPending = [false, false, false, false, false];
  if (m.auction.botPending[seat]) return;

  const auctionRef = m.auction;
  const expectedRound = m.round;
  const expectedDealSeq = m.dealSeq;
  const expectedVersion = auctionRef.version;

  auctionRef.botSeen[seat] = expectedVersion;
  auctionRef.botPending[seat] = true;

  const hand = m.seats[seat].hand;
  const params = normalizeBotStrategy(m.botStrategy);
  const role = determineRole(hand, params, m.kitty || []);
  const receivedSignals = extractReceivedSignals(m.bidHistory || [], seat, m.round, params);
  const highSnap = { ...auctionRef.high };
  const bidCtx = {
    bidHistory: m.bidHistory,
    mySeat: seat,
    openKitty: m.kitty,
    matchScores: m.matchScores,
    round: m.round,
    minBid: auctionRef.minBid,
    mult: m.mult,
    matchRatingRounds: m.matchRatingRounds || [],
  };

  void evaluateOnlineBidAsync(hand, highSnap, role, params, receivedSignals, bidCtx)
    .then(dec => {
      if (
        m.phase !== 'auction' ||
        m.round !== expectedRound ||
        m.dealSeq !== expectedDealSeq ||
        m.auction !== auctionRef ||
        auctionRef.needsHumanConfirm ||
        auctionRef.version !== expectedVersion ||
        !m.seats[seat]?.bot ||
        !auctionRef.active.includes(seat) ||
        auctionRef.approved[seat]
      ) {
        return;
      }
      const myRoundBids = (m.bidHistory || []).filter((b: any) => b.round === m.round && b.seat === seat && Number(b.num) >= 13);
      const lastMyBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
      if (dec.type === 'BID' && classifyAuctionBid(auctionRef, seat, dec.num, dec.suit as BidSuit, lastMyBid) !== 'invalid') {
        onlineDoBid(m, seat, dec.num, dec.suit as BidSuit, false, dec.intent);
      } else if (auctionRef.requiredBidSeat === seat && auctionRef.high.num < 13) {
        const forcedNum = auctionRef.minBid || 13;
        const forcedSuit = strongestSuit(m.seats[seat].hand) as BidSuit;
        onlineDoBid(m, seat, forcedNum, forcedSuit, false, 'forced-stand');
      } else {
        onlineDoApprove(m, seat);
      }
    })
    .catch(err => {
      console.warn('[online-bot-ai] bid error:', (err as Error)?.message || err);
      if (
        m.phase !== 'auction' ||
        m.round !== expectedRound ||
        m.dealSeq !== expectedDealSeq ||
        m.auction !== auctionRef ||
        auctionRef.needsHumanConfirm ||
        auctionRef.version !== expectedVersion ||
        !m.seats[seat]?.bot ||
        !auctionRef.active.includes(seat) ||
        auctionRef.approved[seat]
      ) {
        return;
      }
      const dec = decideNextBid(hand, highSnap, role, params, receivedSignals, bidCtx);
      const myRoundBids = (m.bidHistory || []).filter((b: any) => b.round === m.round && b.seat === seat && Number(b.num) >= 13);
      const lastMyBid = myRoundBids.length > 0 ? myRoundBids[myRoundBids.length - 1] : null;
      if (dec.type === 'BID' && classifyAuctionBid(auctionRef, seat, dec.num, dec.suit as BidSuit, lastMyBid) !== 'invalid') {
        onlineDoBid(m, seat, dec.num, dec.suit as BidSuit, false, dec.intent);
      } else if (auctionRef.requiredBidSeat === seat && auctionRef.high.num < 13) {
        const forcedNum = auctionRef.minBid || 13;
        const forcedSuit = strongestSuit(m.seats[seat].hand) as BidSuit;
        onlineDoBid(m, seat, forcedNum, forcedSuit, false, 'forced-stand');
      } else {
        onlineDoApprove(m, seat);
      }
    })
    .finally(() => {
      if (auctionRef.botPending) auctionRef.botPending[seat] = false;
    });
}

function buildOnlineDeclareWinCtx(m: any, seat: number) {
  const c = m.contract;
  const hand = m.seats[seat].hand as Card[];
  return {
    hand,
    trick: m.trick,
    trickNo: m.trickNo,
    contract: c,
    playedCards: m.playedCards,
    voids: m.voids,
    seat,
    discardedKitty: seat === c.nap ? m.discardedKitty : (m.discardedKitty || []).filter((k: Card) => FACE.includes(k.rank)),
    players: m.seats.map((s: any) => ({ handCount: s.hand.length })),
    points: m.seats.map((s: any) => s.points),
    allianceKittyPoints: m.allianceKittyPoints,
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
  };
}

function buildOnlinePlayCtx(m: any, seat: number, params: StrategyParams) {
  const hand = m.seats[seat].hand as Card[];
  const legal = legalCardsFor(hand, m.trick, m.trickNo);
  const c = m.contract;
  const safePlay = buildBotPlaySafeContract({
    contract: c,
    seat,
    hand,
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
  });
  const currentWinner = m.trick.length ? winningEntry(safePlay.contract, m.trickNo, m.trick) : null;
  return {
    hand,
    legal,
    trick: m.trick,
    trickNo: m.trickNo,
    contract: safePlay.contract,
    publicAllLastInfo: safePlay.publicAllLastInfo,
    playedCards: m.playedCards,
    roundTricks: m.roundTricks || [],
    voids: m.voids,
    bidHistory: m.bidHistory || [],
    seat,
    deputy: safePlay.knownDeputy,
    openKitty: m.openKitty || [],
    discardedKitty: seat === c.nap ? m.discardedKitty : (m.discardedKitty || []).filter((k: Card) => FACE.includes(k.rank)),
    isMySideNap: safePlay.isMySideNap,
    isCurrentNapWinning: currentWinner
      ? (currentWinner.seat === c.nap || (!c.solo && c.revealedCall && currentWinner.seat === c.deputy))
      : false,
    isRevealed: !!c.revealedCall,
    isNapLeading: m.trick.length > 0 && m.trick[0].seat === c.nap,
    lastSeat: m.trick.length === 4,
    params: { ...normalizeBotStrategy(params), maxThinkTimeMs: m.kind === 'friend' ? 750 : 650 },
    call: c.call,
    points: m.seats.map((s: any) => s.points),
    allianceKittyPoints: m.allianceKittyPoints,
    currentNapPoints: m.seats[c.nap].points + (c.solo || !c.revealedCall ? 0 : (m.seats[c.deputy]?.points || 0)),
    experience: null,
    players: m.seats.map((s: any) => ({ handCount: s.hand.length })),
    round: m.round,
    mult: m.mult,
    matchScores: m.matchScores,
  };
}

function runOnlineBotStep(m: any, forceSeat?: number) {
  const params = normalizeBotStrategy(m.botStrategy);
  const targetSeat = forceSeat !== undefined ? forceSeat : m.active;
  const isForced = forceSeat !== undefined;
  if (m.phase === 'green-prompt') {
    const seat = m.active;
    if (isForced || m.seats[seat]?.bot) {
      commitOnlineTurnBank(m, seat);
      m.redraws++;
      m.mult++;
      m.phase = 'redeal';
      m.active = -1;
      m.turnStartAt = 0;
      m.notice = `${m.seats[seat].player.username}に絵札がないため、倍率${m.mult}倍で配り直します。`;
      m.deadline = Date.now() + 1400;
      publishOnline(m);
    }
    return;
  }
  if (m.phase === 'appeal-offer') {
    const seat = m.appeal?.bottomSeat;
    if (isForced || m.seats[seat]?.bot) {
      commitOnlineTurnBank(m, seat);
      const summary = computeAllLastSummary(m.matchScores, m.mult);
      if (!summary.canAppeal) {
        m.phase = 'auction';
        m.active = -1;
        m.turnStartAt = 0;
        startOnlineAuctionIdleTimer(m);
        m.appealInfo = summary.appealDisabledReason;
        m.notice = `${summary.appealDisabledReason}。そのまま競りを開始します。`;
        scheduleOnlineAuctionBots(m);
        publishOnline(m);
      } else {
        m.phase = 'appeal-response';
        m.active = m.appeal.fourthSeat;
        startOnlineTurnTimer(m, m.active);
        m.notice = '5位がアピールしました。4位はJ・マイティを申告するか、申告せず立てます。';
        publishOnline(m);
      }
    }
    return;
  }
  if (m.phase === 'appeal-response') {
    const seat = m.appeal?.fourthSeat;
    if (isForced || m.seats[seat]?.bot) {
      commitOnlineTurnBank(m, seat);
      const held = ['♣J', '♦J', '♥J', '♠J', '♠A'].filter(id => m.seats[seat].hand.some((c: Card) => c.id === id));
      m.appealInfo = `${m.seats[seat].player.username}の申告：${held.length ? held.join(' ') : 'なし'}`;
      m.phase = 'auction';
      m.active = -1;
      m.turnStartAt = 0;
      startOnlineAuctionIdleTimer(m);
      m.notice = m.appealInfo;
      scheduleOnlineAuctionBots(m);
      publishOnline(m);
    }
    return;
  }
  if (m.phase === 'discard' && (isForced || m.seats[targetSeat]?.bot)) {
    if (m.botThinking) return;
    const expectedRound = m.round;
    const expectedDealSeq = m.dealSeq;
    const hand = m.seats[targetSeat].hand as Card[];
    const suit = m.contract.suit;
    const receivedSignals = extractReceivedSignals(m.bidHistory || [], targetSeat, m.round, params);
    const rolloutBudgetMs = (m.kind === 'friend' && !isForced) ? 600 : 350;
    const discardOpts = {
      num: m.contract.num, params, receivedSignals, seat: targetSeat, bidHistory: m.bidHistory, rolloutBudgetMs,
    };
    m.botThinking = true;
    void evaluateOnlineDiscardAsync(hand, suit, discardOpts)
      .then(chosen => {
        if (
          m.phase !== 'discard' ||
          m.round !== expectedRound ||
          m.dealSeq !== expectedDealSeq ||
          m.active !== targetSeat
        ) {
          return;
        }
        onlineDiscard(m, targetSeat, chosen.map(c => c.id));
      })
      .catch(err => {
        console.warn('[online-bot-ai] discard error:', (err as Error)?.message || err);
        if (
          m.phase === 'discard' &&
          m.round === expectedRound &&
          m.dealSeq === expectedDealSeq &&
          m.active === targetSeat
        ) {
          const drop = chooseDiscard(hand, suit, discardOpts).map(c => c.id);
          onlineDiscard(m, targetSeat, drop);
        }
      })
      .finally(() => {
        m.botThinking = false;
      });
    return;
  }
  if (m.phase === 'call' && (isForced || m.seats[targetSeat]?.bot)) {
    if (m.botThinking) return;
    const expectedRound = m.round;
    const expectedDealSeq = m.dealSeq;
    const hand = m.seats[targetSeat].hand;
    const forceSolo = Boolean(m.contract.solo) || isOnlineSoloForced(m.matchScores, m.mult, m.round, targetSeat);
    const receivedSignals = extractReceivedSignals(m.bidHistory || [], targetSeat, m.round, params);
    const rolloutBudgetMs = (m.kind === 'friend' && !isForced) ? 600 : 350;
    const callCtx = {
      seat: targetSeat,
      bidHistory: m.bidHistory,
      rolloutBudgetMs,
      forceSolo,
      round: m.round,
      mult: m.mult,
      matchScores: m.matchScores,
      matchRatingRounds: m.matchRatingRounds || [],
    };
    m.botThinking = true;
    void evaluateOnlineCallAsync(
      hand,
      m.discardedKitty,
      m.contract.suit,
      m.contract.num,
      params,
      receivedSignals,
      callCtx,
    )
      .then(call => {
        if (
          m.phase !== 'call' ||
          m.round !== expectedRound ||
          m.dealSeq !== expectedDealSeq ||
          m.active !== targetSeat
        ) {
          return;
        }
        onlineCallCard(m, targetSeat, call.suit, call.rank as Rank);
      })
      .catch(err => {
        console.warn('[online-bot-ai] call error:', (err as Error)?.message || err);
        if (
          m.phase === 'call' &&
          m.round === expectedRound &&
          m.dealSeq === expectedDealSeq &&
          m.active === targetSeat
        ) {
          const call = chooseNapoleonCall(
            hand,
            m.discardedKitty,
            m.contract.suit,
            m.contract.num,
            params,
            receivedSignals,
            callCtx,
          );
          onlineCallCard(m, targetSeat, call.suit, call.rank);
        }
      })
      .finally(() => {
        m.botThinking = false;
      });
    return;
  }
  if (m.phase === 'play' && (isForced || m.seats[targetSeat]?.bot)) {
    if (m.botThinking) return;
    const expectedRound = m.round;
    const expectedDealSeq = m.dealSeq;
    const expectedTrickNo = m.trickNo;
    const expectedTrickLen = m.trick.length;
    const ctx = buildOnlinePlayCtx(m, targetSeat, params);
    if (!ctx.legal.length) return;

    const isFriendDeep = m.kind === 'friend' && !isForced;
    m.botThinking = true;
    void evaluateOnlinePlayMultiShard(ctx, {
      shards: isFriendDeep ? 6 : (isForced ? 3 : 4),
      perShardMs: isForced ? 350 : (isFriendDeep ? 750 : 1300),
      maxTotalMs: isForced ? 1100 : (isFriendDeep ? 3600 : 2600),
      yieldBetweenShards: true,
    })
      .then(chosen => {
        if (
          m.phase !== 'play' ||
          m.round !== expectedRound ||
          m.dealSeq !== expectedDealSeq ||
          m.trickNo !== expectedTrickNo ||
          m.trick.length !== expectedTrickLen ||
          m.active !== targetSeat
        ) {
          return;
        }
        const pick = chosen || ctx.legal[0];
        if (pick) onlinePlayCard(m, targetSeat, pick.id);
      })
      .catch(err => {
        console.warn('[online-bot-ai] error:', (err as Error)?.message || err);
        if (
          m.phase === 'play' &&
          m.round === expectedRound &&
          m.dealSeq === expectedDealSeq &&
          m.trickNo === expectedTrickNo &&
          m.trick.length === expectedTrickLen &&
          m.active === targetSeat
        ) {
          const fallback = chooseCardWithMCTS(ctx) || chooseCardToPlay(ctx) || ctx.legal[0];
          if (fallback) onlinePlayCard(m, targetSeat, fallback.id);
        }
      })
      .finally(() => {
        m.botThinking = false;
      });
  }
}

function advanceOnlineFromAllLastConfirm(m: any, now: number) {
  const summary = m.allLastConfirm?.summary || computeAllLastSummary(m.matchScores, m.mult);
  m.allLastConfirm = null;
  if (summary.canAppeal) {
    m.phase = 'appeal-offer';
    m.active = summary.bottomSeat;
    m.auctionIdleDeadline = 0;
    m.notice = 'オールラスト：5位は4位にJ・マイティの所持を尋ねられます。';
    startOnlineTurnTimer(m, m.active);
  } else {
    m.phase = 'auction';
    m.active = -1;
    m.turnStartAt = 0;
    m.deadline = 0;
    m.appealInfo = summary.appealDisabledReason;
    m.notice = `${summary.appealDisabledReason}。そのまま競りを開始します。`;
    startOnlineAuctionIdleTimer(m, now);
    scheduleOnlineAuctionBots(m);
  }
}

function enterOnlineAuctionOrAllLast(m: any, now: number) {
  if (m.round >= 10) {
    const summary = computeAllLastSummary(m.matchScores, m.mult);
    m.auction = {
      active: summary.eligible,
      approved: [false, false, false, false, false],
      minBid: summary.normal.achievable ? summary.normal.minBid : (summary.soloMin?.achievable ? summary.soloMin.minBid : 20),
      high: { num: 12, suit: '', player: -1, solo: false },
      requiredBidSeat: null,
      version: 0,
      needsHumanConfirm: false,
      bidLockUntil: 0,
      lastBidSeat: -1,
      botAt: [0, 0, 0, 0, 0],
      botSeen: [-1, -1, -1, -1, -1],
    };
    m.appeal = { bottomSeat: summary.bottomSeat, fourthSeat: summary.fourthSeat };
    m.appealInfo = summary.canAppeal ? '' : summary.appealDisabledReason;
    const autoConfirmDisc = shouldAutoConfirmDisconnectedSeat(m.kind);
    const confirmed = m.seats.map((s: any) => !!(s.bot || s.abandoned || (autoConfirmDisc && s.disconnected)));
    m.allLastConfirm = { confirmed, summary };
    if (confirmed.every(Boolean)) {
      advanceOnlineFromAllLastConfirm(m, now);
    } else {
      m.phase = 'all-last-confirm';
      m.active = -1;
      m.turnStartAt = 0;
      m.auctionIdleDeadline = 0;
      const confirmTimeoutMs = getAllLastConfirmTimeoutMs(m.kind);
      m.deadline = confirmTimeoutMs > 0 ? now + confirmTimeoutMs : 0;
      const agPrefix = m.mult > 1 ? `オールグリーン${m.mult}倍：` : '';
      const stageLabel = m.playoff
        ? `プレーオフ（延長第${Math.max(1, m.playoffCount || 1)}戦）`
        : 'オーラス（第10局）';
      m.notice = `${agPrefix}${stageLabel}：最低宣言枚数を確認してください。全員の確認で進行します。`;
    }
  } else {
    m.phase = 'auction';
    m.auction = {
      active: [0, 1, 2, 3, 4],
      approved: [false, false, false, false, false],
      minBid: 13,
      high: { num: 12, suit: '', player: -1, solo: false },
      requiredBidSeat: null,
      version: 0,
      needsHumanConfirm: false,
      bidLockUntil: 0,
      lastBidSeat: -1,
      botAt: [0, 0, 0, 0, 0],
      botSeen: [-1, -1, -1, -1, -1],
    };
    m.active = -1;
    m.appeal = null;
    m.allLastConfirm = null;
    if (m.mult > 1) {
      m.notice = `オールグリーン（絵札なし）により${m.mult}倍！ 一斉競り開始：いつでも宣言・承認できます。`;
    }
    startOnlineAuctionIdleTimer(m, now);
    m.turnStartAt = 0;
    m.deadline = 0;
    scheduleOnlineAuctionBots(m);
  }
}

const matchTickTimer = setInterval(() => {
  const now = Date.now();
  for (const m of matches.values()) {
    const timedMatch = hasMatchTimeLimit(m.kind);
    if (m.phase === 'prep' && now >= m.deadline) {
      enterOnlineAuctionOrAllLast(m, now);
      publishOnline(m);
    } else if (m.phase === 'all-last-confirm' && m.allLastConfirm) {
      const autoConfirmDisc = shouldAutoConfirmDisconnectedSeat(m.kind);
      let changed = false;
      for (let i = 0; i < 5; i++) {
        const s = m.seats[i];
        if (!m.allLastConfirm.confirmed[i] && (s?.bot || s?.abandoned || (autoConfirmDisc && s?.disconnected))) {
          m.allLastConfirm.confirmed[i] = true;
          changed = true;
        }
      }
      if (m.allLastConfirm.confirmed.every(Boolean) || (timedMatch && m.deadline > 0 && now >= m.deadline)) {
        advanceOnlineFromAllLastConfirm(m, now);
        publishOnline(m);
      } else if (changed) {
        publishOnline(m);
      }
    } else if (m.phase === 'redeal' && now >= m.deadline) {
      dealOnline(m);
      publishOnline(m);
    } else if (m.phase === 'trick-end' && now >= m.deadline) {
      if (m.earlyFinish || m.trickNo >= 9) onlineFinishRound(m);
      else {
        m.trickNo++;
        m.trick = [];
        m.phase = 'play';
        startOnlineTurnTimer(m, m.active);
        publishOnline(m);
      }
    } else if (shouldTickAdvanceOnlineRoundResult({ kind: m.kind, phase: m.phase, deadline: m.deadline, now })) {
      advanceOnlineFromRoundResult(m);
    } else if (m.phase === 'auction' && m.auction) {
      const highPlayer = m.auction.high.player;
      const waitingOnlyForHumanBidder =
        highPlayer >= 0 &&
        !m.seats[highPlayer]?.bot &&
        !m.auction.approved[highPlayer] &&
        m.auction.active.every((s: number) => s === highPlayer || m.auction.approved[s]);
      if (waitingOnlyForHumanBidder) {
        if (timedMatch && m.deadline > 0 && now >= m.deadline) {
          commitOnlineTurnBank(m, highPlayer);
          m.auction.approved[highPlayer] = true;
          m.auction.needsHumanConfirm = false;
          onlineAuctionDone(m, highPlayer);
        }
      } else if (timedMatch && m.auction.high.num < 13 && m.auctionIdleDeadline > 0 && now >= m.auctionIdleDeadline) {
        const timeoutNotice = m.round >= 10
          ? `${AUCTION_IDLE_SECONDS}秒経過したため、オールラスト強制立ちを行います。`
          : `${AUCTION_IDLE_SECONDS}秒間誰も立たなかったため流局（配り直し）します。`;
        onlineAuctionDone(m, -1, timeoutNotice);
      } else {
        const readyBot = m.auction.active.find((s: number) =>
          m.seats[s]?.bot &&
          !m.auction.approved[s] &&
          !m.auction.botPending?.[s] &&
          (m.auction.requiredBidSeat === null || m.auction.requiredBidSeat === s) &&
          (m.auction.botSeen?.[s] ?? -1) < m.auction.version &&
          !isAuctionBidLocked(m.auction, s, now) &&
          now >= (m.auction.botAt?.[s] || 0),
        );
        if (readyBot !== undefined) {
          runOnlineBotAuctionSeat(m, readyBot);
        }
      }
    } else if (['green-prompt', 'appeal-offer', 'appeal-response', 'discard', 'call', 'play'].includes(m.phase)) {
      if (m.botThinking) continue;
      if (m.active >= 0 && m.seats[m.active]?.bot) {
        if (!m.botThinkAt) m.botThinkAt = now + 450;
        else if (now >= m.botThinkAt) { m.botThinkAt = 0; runOnlineBotStep(m); }
      } else if (timedMatch && m.active >= 0 && !m.seats[m.active]?.bot && m.deadline > 0 && now >= m.deadline) {
        m.playPools[m.active] = 0;
        runOnlineBotStep(m, m.active);
      }
    }
  }
}, 300);
matchTickTimer.unref();

// WebSocket ping/pong heartbeat to clean up dead sockets & keep proxy connections alive
const wsHeartbeat = setInterval(() => {
  for (const conn of conns.values()) {
    if (!conn.isAlive) {
      try { conn.ws.terminate(); } catch {}
      continue;
    }
    conn.isAlive = false;
    try { conn.ws.ping(); } catch {}
  }
}, 25000);
wsHeartbeat.unref();

function detachFromActiveMatch(connId: string) {
  const mId = connMatch.get(connId);
  if (!mId) return;
  const m = matches.get(mId);
  if (m) {
    const s = m.seats.find((x: any) => x.connId === connId);
    if (s) {
      s.connId = null;
      s.bot = true;
      s.disconnected = false;
      s.abandoned = true;
      const base = s.originalName || s.player.username.replace(/\(COM\)$/, '');
      s.player.username = `${base}(COM)`;
      m.notice = `${base}が途中退出しました（COM代行）。`;
    }
    if (
      m.kind === 'friend' &&
      m.phase === 'round-result' &&
      evaluateFriendNextRoundReady(m.seats, m.nextRoundReady).allReady
    ) {
      advanceOnlineFromRoundResult(m);
    } else {
      publishOnline(m);
    }
    if (m.kind === 'friend' && m.chatGroupId && m.seats.every((seat: any) => seat.bot || seat.abandoned)) {
      friendChatStore.deleteThread(m.chatGroupId);
    }
  }
  connMatch.delete(connId);
}

function markDisconnectedFromMatch(connId: string) {
  const mId = connMatch.get(connId);
  if (!mId) return;
  const m = matches.get(mId);
  if (m && m.phase !== 'result') {
    const s = m.seats.find((x: any) => x.connId === connId);
    if (s && !s.abandoned) {
      const takeover = shouldBotTakeoverOnDisconnect(m.kind);
      s.connId = null;
      s.disconnected = true;
      s.disconnectedAt = Date.now();
      s.bot = takeover; // Ranked uses temporary COM takeover; Friend mode pauses & waits indefinitely
      const base = s.originalName || s.player.username;
      m.notice = takeover
        ? `${base}の接続が切れました（復帰待ち・COM一時代行）。`
        : `${base}が一時離脱しました（復帰するまで待機中・COMは打ちません）。`;
      publishOnline(m);
    }
  }
  connMatch.delete(connId);
}

function findRejoinableSeat(params: {
  matchId?: string | null;
  reconnectToken?: string | null;
  uid?: string | null;
  clientId?: string | null;
}) {
  const targetMatchId = typeof params.matchId === 'string' && params.matchId ? params.matchId : null;
  const token = typeof params.reconnectToken === 'string' && params.reconnectToken ? params.reconnectToken : null;
  const uid = typeof params.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(params.uid) ? params.uid : null;
  const clientId = sanitizeClientId(params.clientId);
  if (!token && !uid && !clientId) return null;

  const candidates = targetMatchId
    ? (matches.has(targetMatchId) ? [matches.get(targetMatchId)] : [])
    : Array.from(matches.values());

  for (const m of candidates) {
    if (!m || m.phase === 'result') continue;
    for (let seatIdx = 0; seatIdx < m.seats.length; seatIdx++) {
      const s = m.seats[seatIdx];
      if (!s || s.abandoned) continue;
      if (token && s.reconnectToken && s.reconnectToken === token) {
        return { match: m, seatIdx, seat: s };
      }
      if (uid && s.originalUserId && s.originalUserId === uid) {
        return { match: m, seatIdx, seat: s };
      }
      if (clientId && s.originalClientId && s.originalClientId === clientId) {
        return { match: m, seatIdx, seat: s };
      }
    }
  }
  return null;
}

const lastStampByConn = new Map<string, number>();

wss.on('connection', (ws) => {
  const id = crypto.randomUUID();
  const conn: WsConn = {
    id,
    ws,
    isAlive: true,
    authUserId: null,
    clientId: null,
    username: 'ゲスト',
    rating: 1000,
    cosmetics: { ...EMPTY_EQUIPPED_COSMETICS },
    send: (msg: any) => { try { ws.send(JSON.stringify(msg)); } catch {} },
  };
  conns.set(id, conn);
  ws.on('pong', () => { conn.isAlive = true; });
  sendSafe(conn, { type: 'connected' });
  broadcastPresence();

  ws.on('message', (raw) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'ping') {
      conn.isAlive = true;
      sendSafe(conn, { type: 'pong' });
      return;
    }

    if (msg.type === 'chat') {
      return;
    }

    // 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）
    if (msg.type === 'friend-chat') {
      const gathering = resolveFriendChatGatheringForConn(conn.id);
      if (!gathering) return;
      const posted = friendChatStore.postMessage({
        groupId: gathering.chatGroupId,
        connId: conn.id,
        identityKey: gathering.identityKey,
        senderName: gathering.senderName,
        rawText: msg.text,
      });
      if (!posted.ok) return;
      const payload = {
        type: 'friend-chat-message',
        groupId: gathering.chatGroupId,
        message: posted.message,
      };
      for (const rcId of gathering.recipientConnIds) {
        sendSafe(conns.get(rcId), payload);
      }
      return;
    }

    if (msg.type === 'sync-profile') {
      if (typeof msg.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(msg.uid)) {
        conn.authUserId = msg.uid;
      }
      const syncCid = sanitizeClientId(msg.clientId);
      if (syncCid) conn.clientId = syncCid;
      if (typeof msg.name === 'string' && msg.name.trim()) {
        conn.username = msg.name.trim().slice(0, 24);
      }
      const parsedRating = Number(msg.rating);
      if (Number.isFinite(parsedRating) && parsedRating >= 100 && parsedRating <= 5000) {
        conn.rating = Math.round(parsedRating);
      }
      if (msg.cosmetics && typeof msg.cosmetics === 'object') {
        conn.cosmetics = sanitizeEquippedCosmetics(msg.cosmetics);
      }
      if (conn.authUserId && store.users[conn.authUserId]) {
        store.users[conn.authUserId].id = conn.username;
        store.users[conn.authUserId].rating = conn.rating;
      }
      const activeMatchId = connMatch.get(conn.id);
      const activeM = activeMatchId ? matches.get(activeMatchId) : null;
      if (activeM) {
        const seat = activeM.seats.find((s: any) => s.connId === conn.id && !s.bot);
        if (seat) {
          seat.cosmetics = conn.cosmetics;
        }
      }
      return;
    }

    if (msg.type === 'join') {
      const existingMatchId = connMatch.get(conn.id);
      if (existingMatchId && matches.has(existingMatchId)) {
        sendSafe(conn, { type: 'room-error', message: '現在対局中のため参加できません。' });
        return;
      }
      if (typeof msg.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(msg.uid)) {
        conn.authUserId = msg.uid;
      }
      if (msg.name) {
        conn.username = String(msg.name).trim().slice(0, 24) || 'ゲスト';
      }
      const parsedRating = Number(msg.rating);
      if (Number.isFinite(parsedRating) && parsedRating >= 100 && parsedRating <= 5000) {
        conn.rating = Math.round(parsedRating);
      }
      if (msg.cosmetics && typeof msg.cosmetics === 'object') {
        conn.cosmetics = sanitizeEquippedCosmetics(msg.cosmetics);
      }

      leaveAnyRematchGroup(conn.id, conn.authUserId);
      const mode = msg.mode === 'ranked' ? 'ranked' : 'friend';
      if (mode === 'ranked') {
        if (!conn.authUserId) {
          sendSafe(conn, { type: 'room-error', message: 'レートバトルに参加するにはGoogleアカウントでログインしてください。' });
          return;
        }
        const affectedRooms = removeConnFromRooms(friendRooms, conn.id);
        notifyAffectedFriendRooms(affectedRooms);
        const { isNewJoin } = upsertRankedQueueEntry(queues.ranked, {
          connId: conn.id,
          authUserId: conn.authUserId,
          username: conn.username,
          rating: conn.rating,
        });
        broadcastRankedQueueStatus();
        broadcastPresence();
        if (queues.ranked.length >= 5) {
          const group = queues.ranked.splice(0, 5);
          beginOnlineMatch('ranked', '', group);
          broadcastRankedQueueStatus();
          broadcastPresence();
        } else if (isNewJoin) {
          void notifyRegisteredPlayersOfRankedJoin(conn.authUserId, conn.username, queues.ranked.length).catch(err => {
            console.warn('[email] ranked join alert error:', (err as Error).message);
          });
        }
        return;
      }

      const clientId = sanitizeClientId(msg.clientId);
      if (clientId) conn.clientId = clientId;
      const normalizedCode = normalizeRoomCode(msg.code);
      const intent =
        msg.intent === 'create'
          ? 'create'
          : msg.intent === 'join'
            ? 'join'
            : normalizedCode
              ? 'join'
              : 'create';
      const joinRes = joinOrCreateFriendRoom(
        friendRooms,
        {
          intent,
          code: normalizedCode || null,
          connId: conn.id,
          uid: conn.authUserId,
          clientId,
          username: conn.username,
          rating: conn.rating,
        },
        makeCode,
      );
      if (!joinRes.ok) {
        sendSafe(conn, { type: 'room-error', message: joinRes.message });
        return;
      }

      const removedRanked = removeRankedQueueEntry(queues.ranked, { connId: conn.id, uid: conn.authUserId });
      if (removedRanked) {
        broadcastRankedQueueStatus();
        broadcastPresence();
      }
      notifyAffectedFriendRooms(joinRes.affectedOtherRooms);

      const { code: targetCode, room } = joinRes;
      if (!room.chatGroupId) {
        room.chatGroupId = crypto.randomUUID();
        friendChatStore.ensureThread(room.chatGroupId);
      }
      room.players.forEach((x: any) => {
        if (!x.disconnectedAt) {
          sendSafe(conns.get(x.id), buildFriendLobbyPayload(room, x.id));
        }
      });
      if (shouldAutoStartFriendRoom(room)) {
        friendRooms.delete(targetCode);
        beginOnlineMatch('friend', targetCode, room.players, room.chatGroupId);
      } else {
        sendFriendChatHistoryToConn(conn, room.chatGroupId);
      }
      return;
    }

    if (msg.type === 'sync-friend-room') {
      if (typeof msg.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(msg.uid)) {
        conn.authUserId = msg.uid;
      }
      if (typeof msg.name === 'string' && msg.name.trim()) {
        conn.username = msg.name.trim().slice(0, 24);
      }
      const parsedRating = Number(msg.rating);
      if (Number.isFinite(parsedRating) && parsedRating >= 100 && parsedRating <= 5000) {
        conn.rating = Math.round(parsedRating);
      }
      if (msg.cosmetics && typeof msg.cosmetics === 'object') {
        conn.cosmetics = sanitizeEquippedCosmetics(msg.cosmetics);
      }
      const syncUid = conn.authUserId;
      const syncClientId = sanitizeClientId(msg.clientId);
      if (syncClientId) conn.clientId = syncClientId;
      const syncCode = msg.code ? normalizeRoomCode(msg.code) : null;
      const reattached = reattachFriendRoomMember(friendRooms, {
        newConnId: conn.id,
        uid: syncUid,
        clientId: syncClientId,
        username: conn.username,
        rating: conn.rating,
        code: syncCode,
      });
      if (reattached) {
        if (!reattached.room.chatGroupId) {
          reattached.room.chatGroupId = crypto.randomUUID();
          friendChatStore.ensureThread(reattached.room.chatGroupId);
        }
        for (const x of reattached.room.players) {
          if (!x.disconnectedAt) {
            sendSafe(conns.get(x.id), buildFriendLobbyPayload(reattached.room, x.id));
          }
        }
        if (shouldAutoStartFriendRoom(reattached.room)) {
          friendRooms.delete(reattached.code);
          beginOnlineMatch('friend', reattached.code, reattached.room.players, reattached.room.chatGroupId);
        } else {
          sendFriendChatHistoryToConn(conn, reattached.room.chatGroupId);
        }
        return;
      }
      const activeHit = findRejoinableSeat({ uid: syncUid, clientId: syncClientId });
      if (activeHit) {
        sendSafe(conn, {
          type: 'active-match-available',
          matchId: activeHit.match.id,
          mode: activeHit.match.kind,
          round: activeHit.match.round,
          reconnectToken: activeHit.seat.reconnectToken,
        });
      } else if (syncCode) {
        sendSafe(conn, { type: 'queue-cancelled' });
      }
      return;
    }

    if (msg.type === 'start-now') {
      for (const [code, room] of friendRooms.entries()) {
        if (room.host === conn.id) {
          friendRooms.delete(code);
          const connectedPlayers = room.players.filter((p: any) => !p.disconnectedAt);
          if (connectedPlayers.length > 0) {
            beginOnlineMatch('friend', code, connectedPlayers, room.chatGroupId || null);
          } else if (room.chatGroupId) {
            friendChatStore.deleteThread(room.chatGroupId);
          }
          break;
        }
      }
      return;
    }

    if (msg.type === 'rejoin-match') {
      const rejoinClientId = sanitizeClientId(msg.clientId);
      if (rejoinClientId) conn.clientId = rejoinClientId;
      const found = findRejoinableSeat({
        matchId: msg.matchId,
        reconnectToken: msg.reconnectToken,
        uid: msg.uid,
        clientId: rejoinClientId,
      });
      if (!found) {
        const completedHit = findCompletedMatchSeat(completedMatches, {
          matchId: msg.matchId,
          reconnectToken: msg.reconnectToken,
          uid: msg.uid,
        });
        if (completedHit) {
          const { match: cm, seatIdx, entry } = completedHit;
          const s = cm.seats[seatIdx];
          entry.deliveredSeats.add(seatIdx);
          if (s.originalUserId) conn.authUserId = s.originalUserId;
          if (s.originalClientId) conn.clientId = s.originalClientId;
          conn.username = s.originalName || s.player.username;
          conn.rating = s.player.rating;
          const players = cm.seats.map((ps: any, i: number) => ({
            seat: i,
            username: ps.player.username,
            rating: ps.player.rating,
            bot: ps.bot,
          }));
          sendSafe(conn, {
            type: 'matched',
            matchId: cm.id,
            mode: cm.kind,
            code: cm.code || null,
            players,
            seat: seatIdx,
            reconnectToken: s.reconnectToken,
            rejoined: true,
          });
          sendSafe(conn, {
            type: 'game-state',
            state: serializeOnlineViewForSeat(cm, seatIdx),
            you: seatIdx,
          });
          sendSafe(conn, { type: 'private-hand', hand: [], legal: [] });
          const rematchGroup = rematchGroups.get(cm.id);
          if (rematchGroup) {
            const member = findRematchMember(rematchGroup, { connId: s.connId || null, uid: s.originalUserId || null });
            if (member && member.status !== 'left') {
              member.connId = conn.id;
              broadcastRematchGroup(rematchGroup);
              if (rematchGroup.mode === 'friend' && rematchGroup.chatGroupId) {
                sendFriendChatHistoryToConn(conn, rematchGroup.chatGroupId);
              }
            }
          }
          return;
        }
        sendSafe(conn, { type: 'rejoin-unavailable' });
        return;
      }
      const { match: m, seatIdx, seat: s } = found;
      if (s.connId && s.connId !== conn.id) {
        connMatch.delete(s.connId);
      }
      s.connId = conn.id;
      s.bot = false;
      s.disconnected = false;
      s.disconnectedAt = 0;
      s.player.username = s.originalName || s.player.username;
      connMatch.set(conn.id, m.id);
      if (s.originalUserId) conn.authUserId = s.originalUserId;
      if (s.originalClientId) conn.clientId = s.originalClientId;
      conn.username = s.player.username;
      conn.rating = s.player.rating;

      const players = m.seats.map((ps: any, i: number) => ({
        seat: i,
        username: ps.player.username,
        rating: ps.player.rating,
        bot: ps.bot,
      }));
      sendSafe(conn, {
        type: 'matched',
        matchId: m.id,
        mode: m.kind,
        code: m.code || null,
        players,
        seat: seatIdx,
        reconnectToken: s.reconnectToken,
        rejoined: true,
      });
      m.notice = `${s.player.username}が対局に復帰しました。`;
      publishOnline(m);
      if (m.kind === 'friend' && m.chatGroupId) {
        sendFriendChatHistoryToConn(conn, m.chatGroupId);
      }
      return;
    }

    if (msg.type === 'check-active-match') {
      const found = findRejoinableSeat({ uid: msg.uid, clientId: msg.clientId });
      if (found) {
        sendSafe(conn, {
          type: 'active-match-available',
          matchId: found.match.id,
          mode: found.match.kind,
          round: found.match.round,
          reconnectToken: found.seat.reconnectToken,
        });
      }
      return;
    }

    if (msg.type === 'sync-ranked-queue') {
      const uid = typeof msg.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(msg.uid) ? msg.uid : null;
      if (!uid) return;
      conn.authUserId = uid;
      const syncQueueCid = sanitizeClientId(msg.clientId);
      if (syncQueueCid) conn.clientId = syncQueueCid;
      const entry = reattachRankedQueueByUid(queues.ranked, uid, conn.id);
      if (entry) {
        conn.username = entry.username;
        conn.rating = entry.rating;
        const count = queues.ranked.length;
        sendSafe(conn, {
          type: 'lobby',
          text: `レートマッチ検索中 · ${count}/5人`,
          queueCount: count,
          joinedAt: entry.joinedAt,
        });
        broadcastPresence();
        return;
      }
      const found = findRejoinableSeat({ uid, clientId: msg.clientId });
      if (found) {
        sendSafe(conn, {
          type: 'active-match-available',
          matchId: found.match.id,
          mode: found.match.kind,
          round: found.match.round,
          reconnectToken: found.seat.reconnectToken,
        });
      }
      // Also reattach to any active post-match rematch group for this player
      for (const group of rematchGroups.values()) {
        const reattached = reattachRematchMemberByUid(group, uid, conn.id);
        if (reattached) {
          broadcastRematchGroup(group);
          if (group.mode === 'friend' && group.chatGroupId) {
            sendFriendChatHistoryToConn(conn, group.chatGroupId);
          }
          break;
        }
      }
      return;
    }

    if (msg.type === 'rematch-ready') {
      const group = findRematchGroupForConn(conn.id, conn.authUserId);
      if (!group) {
        sendSafe(conn, { type: 'rematch-cleared' });
        return;
      }
      const nextStatus = msg.ready === false ? 'pending' : 'ready';
      setMemberRematchStatus(group, { connId: conn.id, uid: conn.authUserId }, nextStatus);
      if (shouldAutoStartRematch(group)) {
        launchRematchFromGroup(group, getReadyConnectedMembers(group));
      } else {
        broadcastRematchGroup(group);
      }
      return;
    }

    if (msg.type === 'rematch-return-lobby') {
      const group = findRematchGroupForConn(conn.id, conn.authUserId);
      if (group) {
        markMemberReturnedToLobby(group, { connId: conn.id, uid: conn.authUserId });
        broadcastRematchGroup(group);
      }
      return;
    }

    if (msg.type === 'rematch-start-now') {
      const group = findRematchGroupForConn(conn.id, conn.authUserId);
      if (!group) {
        sendSafe(conn, { type: 'rematch-cleared' });
        return;
      }
      const me = findRematchMember(group, { connId: conn.id, uid: conn.authUserId });
      if (!me) return;
      if (group.mode === 'friend' && canHostForceStartFriendRematch(group, me.seat)) {
        launchRematchFromGroup(group, getReadyConnectedMembers(group));
        return;
      }
      if (group.mode === 'ranked' && canGroupRequeueRanked(group, me.seat)) {
        requeueRematchGroupIntoRanked(group);
        return;
      }
      broadcastRematchGroup(group);
      return;
    }

    if (msg.type === 'rematch-leave') {
      leaveAnyRematchGroup(conn.id, conn.authUserId);
      friendChatStore.clearConnCooldown(conn.id);
      sendSafe(conn, { type: 'rematch-cleared' });
      return;
    }

    if (msg.type === 'game-stamp') {
      const mId = connMatch.get(conn.id);
      const m = mId ? matches.get(mId) : null;
      const rawInput = msg.stampId ?? msg.text;
      const stamp = findBankaraStamp(rawInput);
      if (!m || !stamp) return;
      const parsedStamp = parseStampVariantId(rawInput);
      const resolvedStampId = parsedStamp?.variantIndex ? `${parsedStamp.baseId}__v${parsedStamp.variantIndex}` : stamp.id;
      const now = Date.now();
      const last = lastStampByConn.get(conn.id) || 0;
      if (now - last < STAMP_COOLDOWN_MS) return;
      lastStampByConn.set(conn.id, now);
      const seatIdx = m.seats.findIndex((s: any) => s.connId === conn.id);
      if (seatIdx < 0) return;
      const stampMsg = {
        type: 'game-stamp',
        stampId: resolvedStampId,
        seat: seatIdx,
        name: m.seats[seatIdx].player.username,
        text: stamp.text,
        at: now,
      };
      m.seats.forEach((s: any) => {
        if (s.connId) sendSafe(conns.get(s.connId), stampMsg);
      });
      return;
    }

    if (msg.type === 'pause-match') {
      const mId = connMatch.get(conn.id);
      const m = mId ? matches.get(mId) : null;
      if (m && m.kind === 'friend' && m.phase !== 'result') {
        markDisconnectedFromMatch(conn.id);
      }
      return;
    }

    if (msg.type === 'cancel-queue' || msg.type === 'leave-room') {
      const cancelUid =
        typeof msg.uid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(msg.uid)
          ? msg.uid
          : conn.authUserId;
      removeRankedQueueEntry(queues.ranked, { connId: conn.id, uid: cancelUid });
      notifyAffectedFriendRooms(removeConnFromRooms(friendRooms, conn.id));
      friendChatStore.clearConnCooldown(conn.id);
      if (msg.type === 'leave-room') {
        detachFromActiveMatch(conn.id);
      }
      sendSafe(conn, { type: 'queue-cancelled' });
      broadcastRankedQueueStatus();
      broadcastPresence();
      return;
    }

    if (msg.type === 'game') {
      const mId = connMatch.get(conn.id);
      const m = mId ? matches.get(mId) : null;
      if (!m) return;
      const seat = m.seats.findIndex((s: any) => s.connId === conn.id);
      if (seat < 0) return;
      const a = msg.action || {};
      if (a.type === 'bid') onlineDoBid(m, seat, Number(a.num), a.suit, a.solo === true);
      else if (a.type === 'approve' || a.type === 'pass') onlineDoApprove(m, seat);
      else if (a.type === 'resume-auction' && m.phase === 'auction' && m.auction?.approved?.[seat]) {
        m.auction.approved[seat] = false;
        m.auction.needsHumanConfirm = false;
        m.active = -1;
        m.turnStartAt = 0;
        m.deadline = 0;
        m.notice = `${m.seats[seat].player.username}が検討中に戻しました。`;
        publishOnline(m);
      }
      else if (a.type === 'confirm-auction' && m.phase === 'auction' && m.auction?.high.player === seat) {
        onlineDoApprove(m, seat);
      }
      else if (a.type === 'reopen-auction' && m.phase === 'auction' && m.auction?.high.player === seat) {
        m.auction.approved[seat] = false;
        m.auction.needsHumanConfirm = false;
        m.auction.version++;
        m.active = -1;
        m.turnStartAt = 0;
        m.deadline = 0;
        scheduleOnlineAuctionBots(m, seat);
        publishOnline(m);
      }
      else if (a.type === 'all-last-confirm' && m.phase === 'all-last-confirm' && m.allLastConfirm) {
        if (!m.allLastConfirm.confirmed[seat]) {
          m.allLastConfirm.confirmed[seat] = true;
          if (m.allLastConfirm.confirmed.every(Boolean)) {
            advanceOnlineFromAllLastConfirm(m, Date.now());
          }
          publishOnline(m);
        }
      }
      else if (a.type === 'appeal-ask' && m.phase === 'appeal-offer' && m.appeal?.bottomSeat === seat) {
        commitOnlineTurnBank(m, seat);
        const summary = computeAllLastSummary(m.matchScores, m.mult);
        if (!summary.canAppeal) {
          m.phase = 'auction';
          m.active = -1;
          m.turnStartAt = 0;
          startOnlineAuctionIdleTimer(m);
          m.appealInfo = summary.appealDisabledReason;
          m.notice = `${summary.appealDisabledReason}。そのまま競りを開始します。`;
          scheduleOnlineAuctionBots(m);
          publishOnline(m);
        } else {
          m.phase = 'appeal-response';
          m.active = m.appeal.fourthSeat;
          startOnlineTurnTimer(m, m.active);
          m.notice = '5位がアピールしました。4位はJ・マイティを申告するか、申告せず立てます。';
          publishOnline(m);
        }
      }
      else if (a.type === 'green-redraw' && m.phase === 'green-prompt' && m.active === seat) {
        commitOnlineTurnBank(m, seat);
        if (a.accept !== false) {
          m.redraws++;
          m.mult++;
          m.phase = 'redeal';
          m.active = -1;
          m.turnStartAt = 0;
          m.notice = `${m.seats[seat].player.username}に絵札がないため、倍率${m.mult}倍で配り直します。`;
          m.deadline = Date.now() + 1400;
          publishOnline(m);
        } else {
          m.notice = '配り直しをスキップして続行します。';
          enterOnlineAuctionOrAllLast(m, Date.now());
          publishOnline(m);
        }
      }
      else if (a.type === 'appeal-skip' && m.phase === 'appeal-offer' && m.appeal?.bottomSeat === seat) {
        commitOnlineTurnBank(m, seat);
        m.phase = 'auction';
        m.active = -1;
        m.turnStartAt = 0;
        startOnlineAuctionIdleTimer(m);
        m.appealInfo = '5位はアピールせず競りへ';
        m.notice = '5位はアピールせず競りに進みました。';
        scheduleOnlineAuctionBots(m);
        publishOnline(m);
      }
      else if (a.type === 'appeal-declare' && m.phase === 'appeal-response' && m.appeal?.fourthSeat === seat) {
        commitOnlineTurnBank(m, seat);
        const held = ['♣J', '♦J', '♥J', '♠J', '♠A'].filter(id => m.seats[seat].hand.some((c: Card) => c.id === id));
        m.appealInfo = `${m.seats[seat].player.username}の申告：${held.length ? held.join(' ') : 'なし'}`;
        m.phase = 'auction';
        m.active = -1;
        m.turnStartAt = 0;
        startOnlineAuctionIdleTimer(m);
        m.notice = m.appealInfo;
        scheduleOnlineAuctionBots(m);
        publishOnline(m);
      }
      else if (a.type === 'appeal-stand' && m.phase === 'appeal-response' && m.appeal?.fourthSeat === seat) {
        commitOnlineTurnBank(m, seat);
        m.appealInfo = `${m.seats[seat].player.username}は申告せず立つことを選択。`;
        m.phase = 'auction';
        m.active = seat;
        m.auction.requiredBidSeat = seat;
        m.turnStartAt = 0;
        startOnlineAuctionIdleTimer(m);
        m.notice = m.appealInfo;
        publishOnline(m);
      }
      else if (a.type === 'discard') onlineDiscard(m, seat, a.cards);
      else if (a.type === 'return-to-discard') onlineReturnToDiscard(m, seat);
      else if (a.type === 'return-to-auction') onlineReturnToAuction(m, seat);
      else if (a.type === 'call') onlineCallCard(m, seat, a.suit, a.rank);
      else if (a.type === 'play') onlinePlayCard(m, seat, a.card);
      else if (a.type === 'declare-win' && m.phase === 'play' && m.active === seat && Array.isArray(m.trick) && m.trick.length === 0 && m.contract) {
        if (canDeclareWin(buildOnlineDeclareWinCtx(m, seat))) {
          commitOnlineTurnBank(m, seat);
          const remainingFace = m.seats.flatMap((ps: any) => ps.hand || []).filter((c: Card) => FACE.includes(c.rank));
          m.seats[seat].points += remainingFace.length;
          m.seats[seat].taken = sortFaceCards([...(m.seats[seat].taken || []), ...remainingFace]);
          m.seats[seat].roundPoints = (m.seats[seat].roundPoints || 0) + remainingFace.length;
          m.seats.forEach((ps: any) => { ps.hand = []; });
          m.trickNo = 10;
          m.earlyFinish = true;
          m.notice = `${m.seats[seat].player.username}が上がり宣言しました！`;
          onlineFinishRound(m);
        }
      }
      else if (a.type === 'next-round' && m.phase === 'round-result') {
        handleOnlineNextRoundAction(m, seat);
      }
    }
  });

  ws.on('close', () => {
    conns.delete(conn.id);
    lastStampByConn.delete(conn.id);
    friendChatStore.clearConnCooldown(conn.id);
    // Keep ranked-queued players and friend-lobby players across mobile background/sleep disconnects (TTL-pruned automatically)
    markRankedQueueDisconnected(queues.ranked, conn.id);
    notifyAffectedFriendRooms(markConnDisconnectedInFriendRooms(friendRooms, conn.id));
    markDisconnectedFromMatch(conn.id);
    for (const [groupId, group] of rematchGroups.entries()) {
      if (markRematchMemberDisconnected(group, conn.id)) {
        const remaining = group.members.filter(m => m.status !== 'left' && (m.connId || m.authUserId));
        if (remaining.length === 0) {
          rematchGroups.delete(groupId);
          if (group.mode === 'friend' && group.chatGroupId) {
            friendChatStore.deleteThread(group.chatGroupId);
          }
        } else {
          broadcastRematchGroup(group);
        }
      }
    }
    broadcastRankedQueueStatus();
    broadcastPresence();
  });
});

// ============================================================
// Vite Dev Middleware or Static Production Serving on Port 3000
// ============================================================
async function start() {
  // GCP / Cloud Run load-balancer friendly keep-alive timeouts
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.on('error', (err) => {
    console.error('[server] HTTP server error:', err);
  });

  let viteMiddleware: ((req: express.Request, res: express.Response, next: express.NextFunction) => void) | null = null;
  let viteReadyPromise: Promise<void> | null = null;
  if (!IS_PRODUCTION) {
    viteReadyPromise = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        plugins: [
          {
            name: 'disable-vite-client-ws',
            enforce: 'post',
            transform(code, id) {
              if (id.endsWith('/vite/dist/client/client.mjs')) {
                return code.replace(
                  /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
                  'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });',
                );
              }
            },
          },
        ],
        appType: 'spa',
      });
      viteMiddleware = vite.middlewares;
    })();
    app.use((req, res, next) => {
      if (viteMiddleware) {
        viteMiddleware(req, res, next);
        return;
      }
      if (viteReadyPromise) {
        viteReadyPromise
          .then(() => {
            if (viteMiddleware) viteMiddleware(req, res, next);
            else next();
          })
          .catch(next);
        return;
      }
      next();
    });
  } else {
    if (fs.existsSync(DIST_PATH)) {
      app.use(
        express.static(DIST_PATH, {
          index: false,
          setHeaders: (res, filePath) => {
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            } else {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        }),
      );
    }
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      if (fs.existsSync(DIST_INDEX_PATH)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(DIST_INDEX_PATH);
        return;
      }
      res.status(200).type('html').send('<!doctype html><html><head><title>Napoleon</title></head><body>OK</body></html>');
    });
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '0.0.0.0', () => {
      server.removeListener('error', reject);
      console.log(`Napoleon server running at http://localhost:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`);
      resolve();
    });
  });

  if (viteReadyPromise) {
    await viteReadyPromise;
  }

  void warmupOnlineBotPool().catch(() => {});

  // Idle-aware internal background COM self-play evolution
  let selfLearnInitialTimer: ReturnType<typeof setTimeout> | null = null;
  let selfLearnIntervalTimer: ReturnType<typeof setInterval> | null = null;
  const runIdleSelfLearnStep = async () => {
    if (!internalSelfLearnEnabled) return;
    if (selfLearnRunning) return;
    if (matches.size > 0) return; // Never compete with active multiplayer matches
    if (selfLearnRuns >= INTERNAL_SELF_LEARN_CONFIG.maxGenerationsPerBoot) return;
    selfLearnRunning = true;
    try {
      const result = await runSelfPlayBatch(simulatorAdapter, 1);
      selfLearnRuns += 1;
      selfLearnLastRunAt = Date.now();
      selfLearnLastGeneration = Number(result?.generation) || selfLearnRuns;
    } catch (err) {
      console.warn('[ai-self-learn] background step skipped:', (err as Error).message);
    } finally {
      selfLearnRunning = false;
    }
  };

  if (internalSelfLearnEnabled) {
    selfLearnInitialTimer = setTimeout(() => {
      void runIdleSelfLearnStep();
    }, INTERNAL_SELF_LEARN_CONFIG.serverInitialDelayMs);
    selfLearnInitialTimer.unref();

    selfLearnIntervalTimer = setInterval(() => {
      void runIdleSelfLearnStep();
    }, INTERNAL_SELF_LEARN_CONFIG.serverIntervalMs);
    selfLearnIntervalTimer.unref();
  }

  // Periodic background-disconnected ranked queue & post-match rematch group TTL sweeper
  const queueSweeperTimer = setInterval(() => {
    const expired = pruneExpiredRankedQueue(queues.ranked);
    if (expired.length > 0) {
      broadcastRankedQueueStatus();
      broadcastPresence();
    }
    const chatIdsByRematch = new Map<string, string | null>();
    for (const [id, group] of rematchGroups.entries()) {
      if (group.mode === 'friend' && group.chatGroupId) {
        chatIdsByRematch.set(id, group.chatGroupId);
      }
    }
    const removedRematchIds = pruneExpiredRematchGroups(rematchGroups);
    for (const removedId of removedRematchIds) {
      friendChatStore.deleteThread(chatIdsByRematch.get(removedId));
    }
    notifyAffectedFriendRooms(pruneExpiredFriendRooms(friendRooms));
  }, 60_000);
  queueSweeperTimer.unref();

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] received ${signal}, shutting down gracefully...`);
    if (selfLearnInitialTimer) clearTimeout(selfLearnInitialTimer);
    if (selfLearnIntervalTimer) clearInterval(selfLearnIntervalTimer);
    clearInterval(matchTickTimer);
    clearInterval(queueSweeperTimer);
    clearInterval(wsHeartbeat);
    void shutdownOnlineBotPool().catch(() => {});
    persistStore();
    for (const conn of conns.values()) {
      try { conn.ws.terminate(); } catch {}
    }
    wss.close(() => {
      server.close(() => process.exit(0));
      server.closeAllConnections?.();
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.env.NAPOLEON_TEST_SKIP_LISTEN !== '1') {
  start().catch(err => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export const __serverTestHooks = {
  wss,
  conns,
  queues,
  friendRooms,
  matches,
  connMatch,
  rematchGroups,
  beginOnlineMatch,
  launchRematchFromGroup,
  dealOnline,
  advanceOnlineFromRoundResult,
  handleOnlineNextRoundAction,
  detachFromActiveMatch,
  markDisconnectedFromMatch,
  publishOnline,
  onlineFinishRound,
  findRejoinableSeat,
  serializeOnlineViewForSeat,
  setSeatRngOverride(rng: ((maxExclusive: number) => number) | null) {
    testSeatRngOverride = rng;
  },
};
