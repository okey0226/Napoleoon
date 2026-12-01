// ai-worker.ts — Web Worker for Parallel MCTS & AES-GCM Encrypted Host Bot Compute

import type { Card } from './constants.ts';
import { getMCTSStats, chooseCardWithMCTS, chooseCardToPlay, evaluatePlayShard } from './ai-tactics.ts';

let __aesKey: CryptoKey | null = null;

async function importAesKey(keyHex: string): Promise<CryptoKey> {
  if (!keyHex || typeof keyHex !== 'string' || keyHex.length !== 64) {
    throw new Error('invalid key hex');
  }
  const bytes = new Uint8Array(keyHex.match(/.{2}/g)!.map(x => parseInt(x, 16)));
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['decrypt']);
}

async function decryptPayload(encrypted: { iv: string; ciphertext: string }): Promise<any> {
  if (!__aesKey) throw new Error('no key set');
  if (!encrypted || !encrypted.iv || !encrypted.ciphertext) throw new Error('invalid payload');
  const iv = new Uint8Array(encrypted.iv.match(/.{2}/g)!.map(x => parseInt(x, 16)));
  const ciphertext = new Uint8Array(encrypted.ciphertext.match(/.{2}/g)!.map(x => parseInt(x, 16)));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, __aesKey, ciphertext);
  return JSON.parse(new TextDecoder().decode(plaintext));
}

self.onmessage = async function (e: MessageEvent) {
  const data = e.data;
  if (!data || !data.type) return;

  if (data.type === 'set-key') {
    try {
      __aesKey = await importAesKey(data.keyHex);
      self.postMessage({ type: 'key-set-ok' });
    } catch (err: any) {
      __aesKey = null;
      self.postMessage({ type: 'key-set-error', error: String(err?.message || err) });
    }
    return;
  }

  if (data.type === 'compute-bot-turn') {
    const requestId = data.requestId;
    try {
      const ctx = await decryptPayload(data.encrypted);
      if (!ctx || !Array.isArray(ctx.legal) || !ctx.legal.length) {
        self.postMessage({ type: 'compute-bot-error', requestId, error: 'empty legal' });
        return;
      }
      let chosen: Card | null = null;
      try {
        chosen = chooseCardWithMCTS(ctx);
      } catch {
        try { chosen = chooseCardToPlay(ctx); } catch {}
      }
      const finalCard: Card = chosen && ctx.legal.some((c: any) => c.id === chosen!.id)
        ? chosen
        : ctx.legal[Math.floor(Math.random() * ctx.legal.length)];
      self.postMessage({
        type: 'compute-bot-result',
        requestId,
        cardId: finalCard.id,
        source: 'host-mcts',
      });
    } catch (err: any) {
      self.postMessage({ type: 'compute-bot-error', requestId, error: String(err?.message || errorMessage(err)) });
    }
    return;
  }

  if (data.type === 'choose-play') {
    const requestId = data.requestId;
    const t0 = Date.now();
    try {
      const ctx = data.ctx;
      if (!ctx || !Array.isArray(ctx.legal) || !ctx.legal.length) {
        self.postMessage({ type: 'choose-play-error', requestId, error: 'empty legal' });
        return;
      }
      let chosen: Card | null = null;
      try {
        chosen = chooseCardWithMCTS(ctx);
      } catch {
        try { chosen = chooseCardToPlay(ctx); } catch {}
      }
      const finalCard: Card = chosen && ctx.legal.some((c: any) => c.id === chosen!.id)
        ? chosen
        : ctx.legal[0];
      self.postMessage({
        type: 'choose-play-result',
        requestId,
        cardId: finalCard.id,
        elapsedMs: Date.now() - t0,
      });
    } catch (err: any) {
      self.postMessage({ type: 'choose-play-error', requestId, error: errorMessage(err) });
    }
    return;
  }

  if (data.type === 'choose-play-shard') {
    const requestId = data.requestId;
    const t0 = Date.now();
    try {
      const ctx = data.ctx;
      if (!ctx || !Array.isArray(ctx.legal) || !ctx.legal.length) {
        self.postMessage({ type: 'choose-play-shard-error', requestId, error: 'empty legal' });
        return;
      }
      const shard = evaluatePlayShard(ctx);
      self.postMessage({
        type: 'choose-play-shard-result',
        requestId,
        shard,
        elapsedMs: Date.now() - t0,
      });
    } catch (err: any) {
      self.postMessage({ type: 'choose-play-shard-error', requestId, error: errorMessage(err) });
    }
    return;
  }

  if (data.type === 'calculate') {
    try {
      const stats = getMCTSStats(data.ctx);
      self.postMessage({ type: 'result', stats });
    } catch (error: any) {
      self.postMessage({ type: 'error', error: String(error?.message || error) });
    }
  }
};

function errorMessage(err: any): string {
  return err && typeof err === 'object' && 'message' in err ? String(err.message) : String(err);
}
