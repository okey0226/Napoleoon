import type { Card } from './constants.ts';
import { chooseCardToPlay, chooseCardWithMCTS, evaluatePlayShard } from './ai-tactics.ts';
import { mergePlayShardResults, type PlayShardResult } from './ai-superhuman.ts';
import { normalizeBotStrategy } from './ai-self-learn.ts';
import { computeAllLastSummary } from './engine.ts';

export interface OnlineMultiShardOptions {
  shards?: number;
  perShardMs?: number;
  maxTotalMs?: number;
  yieldBetweenShards?: boolean;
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

/**
 * Runs multi-shard parallel-equivalent PIMC / 5-Trick Alpha-Beta search for server bots
 * (matching local COM's 4 Web Workers `_workerIndex: 0..3` & `mergePlayShardResults`)
 * while stripping stale opening-book caches and yielding between shards so WS remains responsive.
 */
export async function evaluateOnlinePlayMultiShard(
  ctx: any,
  options: OnlineMultiShardOptions = {},
): Promise<Card | null> {
  const legal: Card[] = Array.isArray(ctx?.legal) ? ctx.legal : [];
  if (!legal.length) return null;
  if (legal.length === 1) return legal[0];

  const shardCount = Math.max(1, Math.min(8, Math.round(options.shards ?? 4)));
  const perShardMs = Math.max(120, Math.min(2000, Math.round(options.perShardMs ?? 550)));
  const maxTotalMs = Math.max(perShardMs, Math.min(8000, Math.round(options.maxTotalMs ?? 2400)));
  const shouldYield = options.yieldBetweenShards !== false;

  const baseParams = normalizeBotStrategy(ctx.params);
  const searchParams = {
    ...baseParams,
    maxThinkTimeMs: perShardMs,
  };

  const startedAt = Date.now();
  const shards: PlayShardResult[] = [];

  for (let wIdx = 0; wIdx < shardCount; wIdx++) {
    if (wIdx >= 2 && Date.now() - startedAt >= maxTotalMs) break;
    const shardCtx = {
      ...ctx,
      experience: null,
      params: searchParams,
      _workerIndex: wIdx,
    };
    const shard = evaluatePlayShard(shardCtx);
    shards.push(shard);
    if (shard.mode === 'forced' && shard.cardId) {
      break;
    }
    if (shouldYield && wIdx + 1 < shardCount) {
      await yieldEventLoop();
    }
  }

  const merged = mergePlayShardResults(shards, legal);
  if (merged && legal.some(c => c.id === merged.id)) {
    return merged;
  }

  const fallbackCtx = {
    ...ctx,
    experience: null,
    params: searchParams,
  };
  const fallback = chooseCardWithMCTS(fallbackCtx) || chooseCardToPlay(fallbackCtx) || legal[0];
  return legal.find(c => c.id === fallback?.id) || legal[0];
}
