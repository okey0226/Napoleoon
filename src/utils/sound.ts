// sound.ts — Web Audio API SFX engine for Napoleon (silent-voice stamps & online cues)

import type { BankaraStamp } from './rankedHelpers.ts';

export type TrickEndOutcome = 'self' | 'ally' | 'opponent';
export type OpponentLeaveKind = 'disconnect' | 'abandon';

export interface OpponentCardPlayOptions {
  isFace?: boolean;
  isSpecial?: boolean;
}

export interface SoundEngineOptions {
  createContext?: () => AudioContext | null;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private readonly createContextFn: () => AudioContext | null;
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null;

  constructor(options: SoundEngineOptions = {}) {
    this.createContextFn =
      options.createContext ??
      (() => {
        if (typeof window === 'undefined') return null;
        const Ctor = window.AudioContext || (window as any).webkitAudioContext;
        return Ctor ? new Ctor() : null;
      });
    this.storage =
      options.storage !== undefined
        ? options.storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;

    try {
      this.muted = this.storage?.getItem('nap_sound_muted') === '1';
    } catch {
      this.muted = false;
    }
  }

  private getCtx(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      this.ctx = this.createContextFn();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume?.().catch(() => {});
    }
    return this.ctx;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(next: boolean): void {
    this.muted = next;
    try {
      this.storage?.setItem('nap_sound_muted', next ? '1' : '0');
    } catch {}
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    if (!this.muted) this.playClick();
    return this.muted;
  }

  private tone(
    freq: number,
    duration: number,
    type: OscillatorType = 'sine',
    gainVal = 0.08,
    delay = 0,
    endFreq?: number,
  ) {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime + Math.max(0, delay);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (typeof endFreq === 'number' && endFreq > 0 && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal, now + Math.min(0.012, duration * 0.35));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  /** Plays a light, voice-free tabletop chime for match stamps */
  playBankaraStamp(stamp: BankaraStamp) {
    if (this.muted) return;
    switch (stamp.effect) {
      case 'shockwave':
      case 'glow':
        this.tone(523.25, 0.09, 'triangle', 0.045);
        this.tone(659.25, 0.12, 'sine', 0.04, 0.05);
        break;
      case 'banner':
      case 'goldburst':
        this.tone(587.33, 0.08, 'triangle', 0.045);
        this.tone(783.99, 0.14, 'sine', 0.045, 0.05);
        break;
      case 'lightning':
        this.tone(440, 0.07, 'triangle', 0.05);
        this.tone(659.25, 0.11, 'triangle', 0.045, 0.045);
        break;
      case 'steam':
        this.tone(392, 0.1, 'sine', 0.035);
        break;
      case 'tremor':
        this.tone(349.23, 0.09, 'sine', 0.04);
        this.tone(293.66, 0.13, 'sine', 0.035, 0.055);
        break;
      case 'sakura':
        this.tone(523.25, 0.09, 'sine', 0.04);
        this.tone(659.25, 0.09, 'sine', 0.04, 0.055);
        this.tone(783.99, 0.14, 'sine', 0.04, 0.11);
        break;
    }
  }

  playClick() {
    this.tone(520, 0.06, 'triangle', 0.05);
  }

  /** Crisp tabletop snap when the local player plays a card */
  playCardSnap() {
    this.tone(310, 0.045, 'triangle', 0.08);
    this.tone(680, 0.035, 'sine', 0.04, 0.012);
  }

  /**
   * Light, crisp notification cue when an opponent plays a card during a match.
   * Distinct from local playCardSnap() with an airy pitch lift so table tempo is immediately audible.
   */
  playOpponentCardPlay(options: OpponentCardPlayOptions = {}) {
    if (this.muted) return;
    if (options.isSpecial) {
      // Special role card (♠A / ♥Q / Same-2 / Trump J): brisk crystalline accent
      this.tone(460, 0.042, 'triangle', 0.06, 0, 620);
      this.tone(880, 0.075, 'sine', 0.045, 0.018);
      this.tone(1174.66, 0.11, 'sine', 0.04, 0.045);
      return;
    }
    // Light woody card flick + airy chime
    this.tone(420, 0.04, 'triangle', 0.055, 0, 560);
    this.tone(740, 0.06, 'sine', 0.038, 0.016);
    if (options.isFace) {
      // Subtle extra sparkle when an opponent drops a face (point) card
      this.tone(987.77, 0.07, 'sine', 0.03, 0.034);
    }
  }

  playBidChime(num = 13) {
    const base = 440 + Math.max(0, num - 13) * 28;
    this.tone(base, 0.14, 'triangle', 0.07);
    this.tone(base * 1.25, 0.16, 'sine', 0.06, 0.05);
  }

  /**
   * Light trick-end notification cue distinguishing self win, ally win, or opponent win.
   * Accepts an optional delaySec so it layers cleanly after the 5th card snap.
   */
  playTrickEnd(outcome: TrickEndOutcome = 'self', delaySec = 0) {
    if (this.muted) return;
    const d = Math.max(0, delaySec);
    if (outcome === 'self') {
      this.tone(523.25, 0.095, 'triangle', 0.06, d);
      this.tone(659.25, 0.11, 'triangle', 0.06, d + 0.05);
      this.tone(783.99, 0.15, 'sine', 0.065, d + 0.1);
    } else if (outcome === 'ally') {
      this.tone(587.33, 0.09, 'triangle', 0.052, d);
      this.tone(880, 0.14, 'sine', 0.055, d + 0.055);
    } else {
      // Opponent won trick: light, soft descending double tap (informative, never harsh)
      this.tone(493.88, 0.085, 'triangle', 0.048, d);
      this.tone(369.99, 0.13, 'sine', 0.045, d + 0.055);
    }
  }

  /** Backward-compatible helper delegating to playTrickEnd */
  playTrickWin(isMyTeam = true) {
    this.playTrickEnd(isMyTeam ? 'self' : 'opponent');
  }

  /** Distinct descending alert cue when an opponent disconnects or abandons an online match */
  playOpponentLeave(kind: OpponentLeaveKind = 'abandon') {
    if (this.muted) return;
    if (kind === 'disconnect') {
      // Temporary disconnect (reconnection possible): soft 2-note downward drop
      this.tone(659.25, 0.1, 'triangle', 0.055, 0, 587.33);
      this.tone(493.88, 0.16, 'sine', 0.052, 0.085);
    } else {
      // Permanent abandonment / mid-match leave: clear 3-note descending cadence
      this.tone(659.25, 0.09, 'triangle', 0.06, 0);
      this.tone(523.25, 0.1, 'triangle', 0.058, 0.075);
      this.tone(392.0, 0.19, 'sine', 0.06, 0.15);
    }
  }

  /** Warm upward 2-note chime when a disconnected opponent rejoins the match */
  playOpponentRejoin() {
    if (this.muted) return;
    this.tone(523.25, 0.085, 'sine', 0.048, 0);
    this.tone(783.99, 0.14, 'triangle', 0.052, 0.065);
  }

  /** Light, friendly bubble-pop double chime when receiving a chat message */
  playChatReceive() {
    if (this.muted) return;
    this.tone(783.99, 0.065, 'sine', 0.05, 0, 880);
    this.tone(1046.5, 0.115, 'sine', 0.052, 0.055);
  }

  playRevealDeputy() {
    this.tone(587.33, 0.12, 'triangle', 0.08);
    this.tone(880, 0.26, 'triangle', 0.09, 0.08);
  }

  playRoundResult(won: boolean) {
    if (won) {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => this.tone(f, 0.24, 'triangle', 0.08, idx * 0.08));
    } else {
      [392, 349.23, 311.13].forEach((f, idx) => this.tone(f, 0.25, 'sine', 0.07, idx * 0.1));
    }
  }

  playMatchFound() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => this.tone(f, 0.18, 'triangle', 0.09, idx * 0.065));
  }

  playTurnAlert() {
    this.tone(660, 0.09, 'sine', 0.055);
    this.tone(880, 0.13, 'triangle', 0.05, 0.06);
  }
}

export const soundFX = new SoundEngine();
