import os from 'node:os';
import { Worker } from 'node:worker_threads';
import type { BidSuit, Card, Rank, Suit } from './constants.ts';
import {
  chooseCardToPlay,
  chooseCardWithMCTS,
  chooseDiscard,
  chooseNapoleonCall,
  decideNextBid,
  evaluatePlayShard,
} from './ai-tactics.ts';
import { mergePlayShardResults, type PlayShardResult } from './ai-superhuman.ts';
import { normalizeBotStrategy } from './ai-self-learn.ts';
import { computeAllLastSummary } from './engine.ts';
import { PROPAGATED_SWITCH_KEYS } from './strict-play-guards.ts';

export interface OnlineMultiShardOptions {
  shards?: number;
  perShardMs?: number;
  maxTotalMs?: number;
  yieldBetweenShards?: boolean;
  useWorkers?: boolean;
}

/**
 * Mirrors engine.ts `isSoloForced` for server-managed online matches.
 */
export function isOnlineSoloForced(
  matchScores: number[],
  mult: number,
  round: number,
  napSeat: number,
): boolean {
  if (round < 10 || !Array.isArray(matchScores) || matchScores.length !== 5) return false;
  const summary = computeAllLastSummary(matchScores, mult);
  if (napSeat !== summary.bottomSeat) return false;
  return !summary.normal.achievable && !summary.teamed.achievable;
}

const yieldEventLoop = (): Promise<void> =>
  new Promise(resolve => {
    if (typeof setImmediate === 'function') {
      setImmediate(resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });

const DEFAULT_POOL_SIZE = Math.min(4, Math.max(1, (os.cpus()?.length || 2) - 1));
const WORKER_SCRIPT_URL = new URL('./online-bot-worker.ts', import.meta.url);

interface QueuedTask {
  id: number;
  buildMessage: (id: number) => any;
  timeoutMs: number;
  cancelled: boolean;
  canStart: () => boolean;
  resolve: (val: any) => void;
  reject: (err: Error) => void;
}

interface PoolWorkerSlot {
  worker: Worker;
  ready: boolean;
  busy: boolean;
  activeTask: QueuedTask | null;
  timer: ReturnType<typeof setTimeout> | null;
  readyResolvers: Array<() => void>;
}

const poolSlots: PoolWorkerSlot[] = [];
const taskQueue: QueuedTask[] = [];
let nextTaskId = 1;
let workersDisabled = false;
let warnedWorkerFallback = false;

export function getOnlineBotPoolStats() {
  return {
    poolSize: poolSlots.length,
    readyWorkers: poolSlots.filter(s => s.ready).length,
    targetPoolSize: DEFAULT_POOL_SIZE,
    busyWorkers: poolSlots.filter(s => s.busy).length,
    queuedTasks: taskQueue.filter(t => !t.cancelled).length,
    workersDisabled,
  };
}

export async function warmupOnlineBotPool(timeoutMs = 3500): Promise<number> {
  if (workersDisabled) return 0;
  const waitPromises: Array<Promise<void>> = [];
  while (poolSlots.length < DEFAULT_POOL_SIZE && !workersDisabled) {
    const slot = createWorkerSlot();
    if (!slot) break;
    if (!slot.ready) {
      waitPromises.push(
        new Promise<void>(resolve => {
          slot.readyResolvers.push(resolve);
        }),
      );
    }
  }
  for (const s of poolSlots) {
    if (!s.ready) {
      waitPromises.push(
        new Promise<void>(resolve => {
          s.readyResolvers.push(resolve);
        }),
      );
    }
  }
  if (waitPromises.length > 0) {
    let t: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      Promise.all(waitPromises),
      new Promise<void>(resolve => {
        t = setTimeout(resolve, timeoutMs);
        if (typeof t.unref === 'function') t.unref();
      }),
    ]);
    if (t) clearTimeout(t);
  }
  return poolSlots.filter(s => s.ready).length;
}

export async function shutdownOnlineBotPool(): Promise<void> {
  while (taskQueue.length > 0) {
    const t = taskQueue.shift()!;
    if (!t.cancelled) {
      t.cancelled = true;
      t.reject(new Error('online-bot-pool shutdown'));
    }
  }
  const slots = poolSlots.splice(0, poolSlots.length);
  await Promise.all(
    slots.map(async s => {
      if (s.timer) clearTimeout(s.timer);
      for (const r of s.readyResolvers.splice(0)) r();
      if (s.activeTask) {
        s.activeTask.reject(new Error('online-bot-pool shutdown'));
        s.activeTask = null;
      }
      try {
        await s.worker.terminate();
      } catch {}
    }),
  );
}

function buildWorkerExecArgv(): string[] | undefined {
  if ((process as any).versions?.bun) return undefined;
  const raw = Array.isArray(process.execArgv) ? process.execArgv : [];
  const filtered: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const arg = raw[i];
    if (arg === '--import' || arg === '--require' || arg === '-r' || arg === '--loader' || arg === '--conditions' || arg === '-C') {
      if (i + 1 < raw.length) {
        filtered.push(arg, raw[i + 1]);
        i++;
      }
      continue;
    }
    if (arg.startsWith('--import=') || arg.startsWith('--require=') || arg.startsWith('--loader=') || arg.startsWith('--experimental-')) {
      filtered.push(arg);
      continue;
    }
  }
  return filtered;
}

function sanitizeForWorker(value: any, depth = 0): any {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'function' || t === 'symbol' || t === 'bigint') return undefined;
  if (depth > 8) return undefined;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeForWorker(item, depth + 1));
  }
  if (value instanceof Set) {
    return Array.from(value);
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'experience' || k === '_diag' || k === 'rng') continue;
    const sv = sanitizeForWorker(v, depth + 1);
    if (sv !== undefined) out[k] = sv;
  }
  return out;
}

function collectDefinedSwitchFlags(ctx: any, params?: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const g = globalThis as Record<string, unknown>;
  for (const key of PROPAGATED_SWITCH_KEYS) {
    const val = ctx?.[key] ?? params?.[key] ?? g?.[key];
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function removeSlot(slot: PoolWorkerSlot) {
  const idx = poolSlots.indexOf(slot);
  if (idx >= 0) poolSlots.splice(idx, 1);
  for (const r of slot.readyResolvers.splice(0)) r();
}

function armSlotTimer(slot: PoolWorkerSlot, task: QueuedTask) {
  if (slot.timer) clearTimeout(slot.timer);
  const effectiveTimeout = slot.ready ? task.timeoutMs : task.timeoutMs + 3000;
  slot.timer = setTimeout(() => {
    removeSlot(slot);
    const err = new Error(`online worker task timeout after ${effectiveTimeout}ms`);
    finishSlotTask(slot, err);
    try {
      void slot.worker.terminate();
    } catch {}
  }, effectiveTimeout);
  if (typeof slot.timer.unref === 'function') slot.timer.unref();
}

function finishSlotTask(slot: PoolWorkerSlot, err: Error | null, result?: any) {
  if (slot.timer) {
    clearTimeout(slot.timer);
    slot.timer = null;
  }
  const task = slot.activeTask;
  slot.activeTask = null;
  slot.busy = false;
  try {
    slot.worker.unref();
  } catch {}
  if (task) {
    if (err) task.reject(err);
    else task.resolve(result);
  }
  pumpQueue();
}

function createWorkerSlot(): PoolWorkerSlot | null {
  if (workersDisabled) return null;
  try {
    const execArgv = buildWorkerExecArgv();
    const worker = new Worker(
      WORKER_SCRIPT_URL,
      execArgv && execArgv.length > 0 ? { execArgv } : undefined,
    );
    try {
      worker.unref();
    } catch {}
    const slot: PoolWorkerSlot = {
      worker,
      ready: false,
      busy: false,
      activeTask: null,
      timer: null,
      readyResolvers: [],
    };

    worker.on('message', (msg: any) => {
      if (msg && msg.type === 'ready') {
        slot.ready = true;
        for (const r of slot.readyResolvers.splice(0)) r();
        if (slot.busy && slot.activeTask) {
          armSlotTimer(slot, slot.activeTask);
        }
        return;
      }
      const task = slot.activeTask;
      if (!task || (msg && typeof msg.id === 'number' && msg.id !== task.id)) {
        return;
      }
      slot.ready = true;
      if (msg?.ok) {
        finishSlotTask(slot, null, msg.result);
      } else {
        finishSlotTask(slot, new Error(msg?.error || 'online worker task failed'));
      }
    });

    worker.on('error', (err: Error) => {
      removeSlot(slot);
      finishSlotTask(slot, err instanceof Error ? err : new Error(String(err)));
      try {
        void worker.terminate();
      } catch {}
    });

    worker.on('exit', (code: number) => {
      const hadTask = slot.activeTask;
      removeSlot(slot);
      if (hadTask) {
        finishSlotTask(slot, new Error(`online worker exited unexpectedly (code=${code})`));
      } else {
        pumpQueue();
      }
    });

    poolSlots.push(slot);
    return slot;
  } catch (err: any) {
    workersDisabled = true;
    if (!warnedWorkerFallback) {
      warnedWorkerFallback = true;
      console.warn('[online-bot-ai] worker_threads unavailable, falling back to sequential+yield:', err?.message || err);
    }
    return null;
  }
}

function pumpQueue() {
  while (taskQueue.length > 0) {
    const nextIdx = taskQueue.findIndex(t => !t.cancelled);
    if (nextIdx < 0) {
      taskQueue.length = 0;
      return;
    }
    if (nextIdx > 0) taskQueue.splice(0, nextIdx);

    const idleSlot =
      poolSlots.find(s => !s.busy) ||
      (poolSlots.length < DEFAULT_POOL_SIZE ? createWorkerSlot() : null);

    if (!idleSlot) return;

    const task = taskQueue.shift()!;
    if (task.cancelled || !task.canStart()) {
      task.resolve(null);
      continue;
    }

    idleSlot.busy = true;
    idleSlot.activeTask = task;
    try {
      idleSlot.worker.ref();
    } catch {}

    const msg = task.buildMessage(task.id);
    armSlotTimer(idleSlot, task);

    try {
      idleSlot.worker.postMessage(msg);
    } catch (err: any) {
      removeSlot(idleSlot);
      finishSlotTask(idleSlot, err instanceof Error ? err : new Error(String(err)));
      try {
        void idleSlot.worker.terminate();
      } catch {}
    }
  }
}

function enqueueWorkerTask<T>(
  buildMessage: (id: number) => any,
  timeoutMs: number,
  canStart: () => boolean = () => true,
): { promise: Promise<T | null>; cancel: () => void } {
  const id = nextTaskId++;
  let taskRef: QueuedTask | null = null;
  const promise = new Promise<T | null>((resolve, reject) => {
    const task: QueuedTask = {
      id,
      buildMessage,
      timeoutMs,
      cancelled: false,
      canStart,
      resolve,
      reject,
    };
    taskRef = task;
    taskQueue.push(task);
    pumpQueue();
  });

  const cancel = () => {
    if (taskRef && !taskRef.cancelled && !poolSlots.some(s => s.activeTask === taskRef)) {
      taskRef.cancelled = true;
      taskRef.resolve(null);
    }
  };

  return { promise, cancel };
}

/**
 * Runs multi-shard parallel PIMC / 5-Trick Alpha-Beta search for server bots
 * across a reusable worker_threads pool (`min(4, max(1, cpus - 1))`) with global queue control,
 * non-blocking event loop, strict maxTotalMs deadline, and graceful sequential+yield fallback.
 */
export async function evaluateOnlinePlayMultiShard(
  ctx: any,
  options: OnlineMultiShardOptions = {},
): Promise<Card | null> {
  const legal: Card[] = Array.isArray(ctx?.legal) ? ctx.legal : [];
  if (!legal.length) return null;
  if (legal.length === 1) return legal[0];

  const shardCount = Math.max(1, Math.min(8, Math.round(options.shards ?? 4)));
  const perShardMs = Math.max(120, Math.min(2000, Math.round(options.perShardMs ?? 1300)));
  const maxTotalMs = Math.max(perShardMs, Math.min(8000, Math.round(options.maxTotalMs ?? 2600)));
  const shouldYield = options.yieldBetweenShards !== false;
  const allowWorkers = options.useWorkers !== false && !workersDisabled;

  const baseParams = normalizeBotStrategy(ctx.params);
  const searchParams = {
    ...baseParams,
    maxThinkTimeMs: perShardMs,
  };
  const definedSwitches = collectDefinedSwitchFlags(ctx, baseParams);

  const startedAt = Date.now();
  const completedShards: PlayShardResult[] = [];
  let deadlineExpired = false;

  if (allowWorkers) {
    try {
      const sanitizedBaseCtx = sanitizeForWorker({
        ...definedSwitches,
        ...ctx,
        experience: null,
        params: searchParams,
      });

      let forcedDetected = false;
      let workerErrorCount = 0;

      const handles: Array<{ promise: Promise<PlayShardResult | null>; cancel: () => void }> = [];
      for (let wIdx = 0; wIdx < shardCount; wIdx++) {
        const handle = enqueueWorkerTask<PlayShardResult>(
          id => {
            const elapsed = Date.now() - startedAt;
            const remWall = Math.max(80, maxTotalMs - elapsed);
            const effBudget = Math.min(perShardMs, remWall);
            const shardCtx = {
              ...sanitizedBaseCtx,
              params: { ...searchParams, maxThinkTimeMs: effBudget },
              _workerIndex: wIdx,
              _shardCount: shardCount,
            };
            return { id, type: 'play-shard', ctx: shardCtx };
          },
          perShardMs + 500,
          () => {
            if (forcedDetected || deadlineExpired) return false;
            const elapsed = Date.now() - startedAt;
            if (completedShards.length >= 1 && elapsed >= maxTotalMs - 30) return false;
            return true;
          },
        );
        handles.push(handle);
      }

      const wrappedPromises = handles.map(h =>
        h.promise
          .then(res => {
            if (res && typeof res === 'object' && 'mode' in res) {
              completedShards.push(res);
              if (res.mode === 'forced' && res.cardId) {
                forcedDetected = true;
                for (const other of handles) other.cancel();
              }
            }
          })
          .catch(() => {
            workerErrorCount++;
          }),
      );

      let wallTimer: ReturnType<typeof setTimeout> | null = null;
      const allDonePromise = Promise.all(wrappedPromises);
      const wallPromise = new Promise<'deadline'>(resolve => {
        wallTimer = setTimeout(() => {
          deadlineExpired = true;
          for (const h of handles) h.cancel();
          resolve('deadline');
        }, maxTotalMs);
        if (typeof wallTimer.unref === 'function') wallTimer.unref();
      });

      await Promise.race([allDonePromise.then(() => 'done' as const), wallPromise]);
      if (wallTimer) clearTimeout(wallTimer);

      if (completedShards.length > 0) {
        const merged = mergePlayShardResults(completedShards, legal);
        if (merged && legal.some(c => c.id === merged.id)) {
          return merged;
        }
      }
      // If all workers failed to start, fall through cleanly to sequential fallback below.
      if (workerErrorCount === shardCount && !warnedWorkerFallback) {
        warnedWorkerFallback = true;
        console.warn('[online-bot-ai] all worker shards failed, falling back to sequential search');
      }
    } catch (err: any) {
      if (!warnedWorkerFallback) {
        warnedWorkerFallback = true;
        console.warn('[online-bot-ai] worker execution error, falling back to sequential:', err?.message || err);
      }
    }
  }

  // Sequential + yield fallback (only when workers disabled/unavailable or failed without hitting wall deadline)
  if (completedShards.length === 0 && !(allowWorkers && deadlineExpired)) {
    for (let wIdx = 0; wIdx < shardCount; wIdx++) {
      const elapsed = Date.now() - startedAt;
      if (wIdx >= 1 && elapsed >= maxTotalMs) break;
      const effBudget = Math.min(perShardMs, Math.max(80, maxTotalMs - elapsed));
      const shardCtx = {
        ...definedSwitches,
        ...ctx,
        experience: null,
        params: { ...searchParams, maxThinkTimeMs: effBudget },
        _workerIndex: wIdx,
        _shardCount: shardCount,
      };
      const shard = evaluatePlayShard(shardCtx);
      completedShards.push(shard);
      if (shard.mode === 'forced' && shard.cardId) {
        break;
      }
      if (shouldYield && wIdx + 1 < shardCount && Date.now() - startedAt < maxTotalMs) {
        await yieldEventLoop();
      }
    }
  }

  if (completedShards.length > 0) {
    const merged = mergePlayShardResults(completedShards, legal);
    if (merged && legal.some(c => c.id === merged.id)) {
      return merged;
    }
  }

  const fallbackCtx = {
    ...definedSwitches,
    ...ctx,
    experience: null,
    params: searchParams,
  };
  const fallback = (allowWorkers && deadlineExpired)
    ? (chooseCardToPlay(fallbackCtx) || legal[0])
    : (chooseCardWithMCTS(fallbackCtx) || chooseCardToPlay(fallbackCtx) || legal[0]);
  return legal.find(c => c.id === fallback?.id) || legal[0];
}

export async function evaluateOnlineDiscardAsync(
  hand: Card[],
  trump: BidSuit,
  opts: any,
): Promise<Card[]> {
  if (!workersDisabled) {
    try {
      const budget = Math.max(350, Number(opts?.rolloutBudgetMs || 350));
      const handle = enqueueWorkerTask<string[]>(id => ({
        id,
        type: 'discard',
        hand: sanitizeForWorker(hand),
        trump,
        opts: sanitizeForWorker(opts),
      }), budget + 800);
      const ids = await handle.promise;
      if (Array.isArray(ids) && ids.length > 0) {
        const picked = ids
          .map(cid => hand.find(c => c.id === cid))
          .filter((c): c is Card => Boolean(c));
        if (picked.length === 2) return picked;
      }
    } catch {}
  }
  return chooseDiscard(hand, trump, opts);
}

export async function evaluateOnlineCallAsync(
  hand10: Card[],
  discardedKitty: Card[],
  trump: BidSuit,
  num: number,
  params: any,
  receivedSignals: any,
  ctx: any,
): Promise<{ suit: Suit; rank: Rank; id: string }> {
  if (!workersDisabled) {
    try {
      const budget = Math.max(350, Number(ctx?.rolloutBudgetMs || 350));
      const callFlags = collectDefinedSwitchFlags(ctx, params);
      const handle = enqueueWorkerTask<{ suit: Suit; rank: Rank; id: string }>(id => ({
        id,
        type: 'call',
        hand10: sanitizeForWorker(hand10),
        discardedKitty: sanitizeForWorker(discardedKitty),
        trump,
        num,
        params: sanitizeForWorker(params),
        receivedSignals: sanitizeForWorker(receivedSignals),
        ctx: sanitizeForWorker({ ...callFlags, ...(ctx || {}) }),
      }), budget + 600);
      const res = await handle.promise;
      if (res && res.suit && res.rank) return res;
    } catch {}
  }
  const c = chooseNapoleonCall(hand10, discardedKitty, trump, num, params, receivedSignals, ctx);
  return { suit: c.suit, rank: c.rank, id: c.id };
}

export async function evaluateOnlineBidAsync(
  hand: Card[],
  high: any,
  role: any,
  params: any,
  receivedSignals: any,
  ctx: any,
): Promise<ReturnType<typeof decideNextBid>> {
  if (!workersDisabled) {
    try {
      const budget = Math.max(1200, Number(params?.bidTimeBudgetMs || 1400));
      const bidFlags = collectDefinedSwitchFlags(ctx, params);
      const handle = enqueueWorkerTask<ReturnType<typeof decideNextBid>>(id => ({
        id,
        type: 'bid',
        hand: sanitizeForWorker(hand),
        high: sanitizeForWorker(high),
        role: sanitizeForWorker(role),
        params: sanitizeForWorker(params),
        receivedSignals: sanitizeForWorker(receivedSignals),
        ctx: sanitizeForWorker({ ...bidFlags, ...(ctx || {}) }),
      }), budget + 600);
      const res = await handle.promise;
      if (res && typeof res === 'object' && 'type' in res) return res;
    } catch {}
  }
  return decideNextBid(hand, high, role, params, receivedSignals, ctx);
}
