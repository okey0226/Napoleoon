import { parentPort } from 'node:worker_threads';
import {
  evaluatePlayShard,
  chooseDiscard,
  chooseNapoleonCall,
  decideNextBid,
} from './ai-tactics.ts';

export type OnlineWorkerRequest =
  | { id: number; type: 'play-shard'; ctx: any }
  | { id: number; type: 'discard'; hand: any; trump: any; opts: any }
  | {
      id: number;
      type: 'call';
      hand10: any;
      discardedKitty: any;
      trump: any;
      num: number;
      params: any;
      receivedSignals: any;
      ctx: any;
    }
  | {
      id: number;
      type: 'bid';
      hand: any;
      high: any;
      role: any;
      params: any;
      receivedSignals: any;
      ctx: any;
    };

export type OnlineWorkerResponse =
  | { id: number; ok: true; result: any; elapsedMs: number }
  | { id: number; ok: false; error: string; elapsedMs: number };

if (parentPort) {
  const port = parentPort;
  port.postMessage({ type: 'ready' });
  port.on('message', (msg: OnlineWorkerRequest) => {
    const t0 = Date.now();
    try {
      if (msg.type === 'play-shard') {
        const ctx = msg.ctx ? { ...msg.ctx, experience: null } : msg.ctx;
        const shard = evaluatePlayShard(ctx);
        port.postMessage({ id: msg.id, ok: true, result: shard, elapsedMs: Date.now() - t0 } satisfies OnlineWorkerResponse);
        return;
      }
      if (msg.type === 'discard') {
        const drop = chooseDiscard(msg.hand, msg.trump, msg.opts);
        port.postMessage({
          id: msg.id,
          ok: true,
          result: drop.map(c => c.id),
          elapsedMs: Date.now() - t0,
        } satisfies OnlineWorkerResponse);
        return;
      }
      if (msg.type === 'call') {
        const call = chooseNapoleonCall(
          msg.hand10,
          msg.discardedKitty,
          msg.trump,
          msg.num,
          msg.params,
          msg.receivedSignals,
          msg.ctx,
        );
        port.postMessage({
          id: msg.id,
          ok: true,
          result: { suit: call.suit, rank: call.rank, id: call.id },
          elapsedMs: Date.now() - t0,
        } satisfies OnlineWorkerResponse);
        return;
      }
      if (msg.type === 'bid') {
        const dec = decideNextBid(msg.hand, msg.high, msg.role, msg.params, msg.receivedSignals, msg.ctx);
        port.postMessage({
          id: msg.id,
          ok: true,
          result: dec,
          elapsedMs: Date.now() - t0,
        } satisfies OnlineWorkerResponse);
        return;
      }
      port.postMessage({
        id: (msg as any)?.id ?? -1,
        ok: false,
        error: `unknown worker message type: ${(msg as any)?.type}`,
        elapsedMs: Date.now() - t0,
      } satisfies OnlineWorkerResponse);
    } catch (err: any) {
      port.postMessage({
        id: msg?.id ?? -1,
        ok: false,
        error: err?.message ? String(err.message) : String(err),
        elapsedMs: Date.now() - t0,
      } satisfies OnlineWorkerResponse);
    }
  });
}
