import test from 'node:test';
import assert from 'node:assert/strict';
import { SoundEngine } from './sound.ts';
import {
  diffTableSoundEvents,
  resolveTrickEndOutcome,
  shouldPlayChatReceiveSound,
  type TableSoundSnapshot,
} from './onlineSoundEvents.ts';
import type { Card } from '../game/constants.ts';

function card(id: string): Card {
  return { suit: id[0] as Card['suit'], rank: id.slice(1) as Card['rank'], id };
}

function createFakeAudioContext() {
  const tones: Array<{
    type: OscillatorType;
    freq: number;
    endFreq?: number;
    startTime: number;
    stopTime: number;
  }> = [];

  const ctx = {
    currentTime: 10,
    state: 'running',
    destination: {},
    resume: () => Promise.resolve(),
    createOscillator() {
      const record = {
        type: 'sine' as OscillatorType,
        freq: 0,
        endFreq: undefined as number | undefined,
        startTime: 0,
        stopTime: 0,
      };
      return {
        get type() {
          return record.type;
        },
        set type(v: OscillatorType) {
          record.type = v;
        },
        frequency: {
          setValueAtTime(f: number) {
            record.freq = f;
          },
          exponentialRampToValueAtTime(f: number) {
            record.endFreq = f;
          },
        },
        connect() {},
        start(t: number) {
          record.startTime = t;
          tones.push(record);
        },
        stop(t: number) {
          record.stopTime = t;
        },
      };
    },
    createGain() {
      return {
        gain: {
          setValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect() {},
      };
    },
  };

  return { ctx: ctx as unknown as AudioContext, tones };
}

function baseSnapshot(overrides: Partial<TableSoundSnapshot> = {}): TableSoundSnapshot {
  return {
    sessionKey: 'online:match-1',
    round: 1,
    dealSeq: 0,
    phase: 'play',
    trickNo: 1,
    trick: [],
    lastTrickWinner: null,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♠',
      call: card('♥A'),
      revealedCall: false,
    },
    players: [0, 1, 2, 3, 4].map(seat => ({ seat, disconnected: false, abandoned: false })),
    myHandIds: ['♣5', '♦7', '♥4'],
    ...overrides,
  };
}

test('SoundEngine synthesizes opponent play, trick-end, leave/rejoin, and chat cues and honors mute', () => {
  const store = new Map<string, string>();
  const { ctx, tones } = createFakeAudioContext();
  const sfx = new SoundEngine({
    createContext: () => ctx,
    storage: {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    },
  });

  sfx.playOpponentCardPlay();
  assert.equal(tones.length, 2, 'Normal opponent card play should play 2 light tones');

  tones.length = 0;
  sfx.playOpponentCardPlay({ isFace: true });
  assert.equal(tones.length, 3, 'Face opponent card play should add a subtle sparkle tone');

  tones.length = 0;
  sfx.playOpponentCardPlay({ isSpecial: true });
  assert.equal(tones.length, 3, 'Special role card play should emit a crisp 3-note accent');

  tones.length = 0;
  sfx.playTrickEnd('self', 0.13);
  assert.equal(tones.length, 3, 'Self trick win should emit ascending 3-note chime');
  assert.ok(tones[0].startTime >= 10.129, 'Trick-end delaySec should offset oscillator startTime');

  tones.length = 0;
  sfx.playTrickEnd('ally');
  assert.equal(tones.length, 2);
  assert.ok(tones[1].freq > tones[0].freq, 'Ally trick win should ascend');

  tones.length = 0;
  sfx.playTrickEnd('opponent');
  assert.equal(tones.length, 2);
  assert.ok(tones[1].freq < tones[0].freq, 'Opponent trick win should gently descend');

  tones.length = 0;
  sfx.playOpponentLeave('disconnect');
  assert.equal(tones.length, 2);
  assert.ok(tones[1].freq < tones[0].freq, 'Disconnect cue should descend');

  tones.length = 0;
  sfx.playOpponentLeave('abandon');
  assert.equal(tones.length, 3, 'Permanent leave cue should play 3-note descending cadence');
  assert.ok(tones[0].freq > tones[1].freq && tones[1].freq > tones[2].freq);

  tones.length = 0;
  sfx.playOpponentRejoin();
  assert.equal(tones.length, 2);
  assert.ok(tones[1].freq > tones[0].freq, 'Rejoin cue should ascend');

  tones.length = 0;
  sfx.playChatReceive();
  assert.equal(tones.length, 2, 'Chat receive cue should play light 2-note chime');
  assert.ok(tones[1].freq > tones[0].freq);

  // Mute suppresses all sound generation and persists state
  tones.length = 0;
  sfx.setMuted(true);
  assert.equal(sfx.isMuted(), true);
  assert.equal(store.get('nap_sound_muted'), '1');
  sfx.playOpponentCardPlay({ isSpecial: true });
  sfx.playTrickEnd('self');
  sfx.playOpponentLeave('abandon');
  sfx.playChatReceive();
  assert.equal(tones.length, 0, 'Muted SoundEngine must not emit any tones');
});

test('diffTableSoundEvents emits opponent card plays, deputy reveal, and staggered trick-end without initial false cues', () => {
  const s0 = baseSnapshot({
    players: [
      { seat: 0, disconnected: false, abandoned: false },
      { seat: 1, disconnected: false, abandoned: true }, // already abandoned before rejoin
      { seat: 2, disconnected: false, abandoned: false },
      { seat: 3, disconnected: false, abandoned: false },
      { seat: 4, disconnected: false, abandoned: false },
    ],
  });

  // Initial hydration must never blast leave/play sounds
  assert.deepEqual(diffTableSoundEvents(null, s0, 0), []);

  // Opponent seat 1 plays a normal card (♣7)
  const s1 = baseSnapshot({
    trick: [{ seat: 1, card: card('♣7') }],
  });
  const ev1 = diffTableSoundEvents(baseSnapshot(), s1, 0);
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].type, 'opponent-card-play');
  if (ev1[0].type === 'opponent-card-play') {
    assert.equal(ev1[0].seat, 1);
    assert.equal(ev1[0].options.isFace, false);
    assert.equal(ev1[0].options.isSpecial, false);
  }

  // Opponent seat 2 plays ♠A (special + face)
  const s2 = baseSnapshot({
    trick: [
      { seat: 1, card: card('♣7') },
      { seat: 2, card: card('♠A') },
    ],
  });
  const ev2 = diffTableSoundEvents(s1, s2, 0);
  assert.equal(ev2.length, 1);
  assert.equal(ev2[0].type, 'opponent-card-play');
  if (ev2[0].type === 'opponent-card-play') {
    assert.equal(ev2[0].options.isFace, true);
    assert.equal(ev2[0].options.isSpecial, true);
  }

  // 5th card plays (deputy reveals ♥A) AND trick-end happens in the same snapshot
  const sBefore5 = baseSnapshot({
    trick: [
      { seat: 1, card: card('♣7') },
      { seat: 2, card: card('♠A') },
      { seat: 3, card: card('♣5') },
      { seat: 4, card: card('♣8') },
    ],
  });
  const sTrickEnd = baseSnapshot({
    phase: 'trick-end',
    lastTrickWinner: 2,
    contract: {
      nap: 0,
      deputy: 2,
      solo: false,
      suit: '♠',
      call: card('♥A'),
      revealedCall: true,
    },
    trick: [
      { seat: 1, card: card('♣7') },
      { seat: 2, card: card('♠A') },
      { seat: 3, card: card('♣5') },
      { seat: 4, card: card('♣8') },
      { seat: 0, card: card('♥A') },
    ],
  });
  const evEnd = diffTableSoundEvents(sBefore5, sTrickEnd, 0);
  assert.deepEqual(
    evEnd.map(e => e.type),
    ['self-card-play', 'deputy-reveal', 'trick-end'],
  );
  const trickEndEv = evEnd.find(e => e.type === 'trick-end');
  assert.ok(trickEndEv && trickEndEv.type === 'trick-end');
  assert.equal(trickEndEv.outcome, 'ally', 'Napoleon hears ally chime when revealed deputy wins');
  assert.ok(trickEndEv.delaySec > 0, 'Trick-end chime is staggered after the 5th card play');
});

test('resolveTrickEndOutcome preserves strict hidden-deputy secrecy before reveal', () => {
  const hiddenContract = {
    nap: 0,
    deputy: 2, // hidden!
    solo: false,
    call: card('♥A'),
    revealedCall: false,
  };

  // Alliance seat 1 watching seat 2 (hidden deputy) vs seat 3 (alliance): MUST produce identical outcome!
  const allySeesHiddenDeputy = resolveTrickEndOutcome(2, 1, hiddenContract, ['♣3', '♦4']);
  const allySeesAlliance = resolveTrickEndOutcome(3, 1, hiddenContract, ['♣3', '♦4']);
  assert.equal(allySeesHiddenDeputy, allySeesAlliance, 'Alliance must NEVER hear a different tone for hidden deputy');
  assert.equal(resolveTrickEndOutcome(0, 1, hiddenContract, ['♣3', '♦4']), 'opponent');

  // Napoleon seat 0 watching hidden deputy seat 2 vs alliance seat 3: MUST produce identical outcome before reveal!
  const napSeesHiddenDeputy = resolveTrickEndOutcome(2, 0, hiddenContract, ['♠A', '♠K']);
  const napSeesAlliance = resolveTrickEndOutcome(3, 0, hiddenContract, ['♠A', '♠K']);
  assert.equal(napSeesHiddenDeputy, napSeesAlliance, 'Napoleon must NEVER learn hidden deputy from trick-end sound');

  // Hidden deputy seat 2 holds ♥A and DOES know Napoleon seat 0 is ally!
  assert.equal(resolveTrickEndOutcome(0, 2, hiddenContract, ['♥A', '♣4']), 'ally');
  assert.equal(resolveTrickEndOutcome(3, 2, hiddenContract, ['♥A', '♣4']), 'opponent');

  // Once revealed, Alliance recognizes deputy seat 2 as opponent
  const revealedContract = { ...hiddenContract, revealedCall: true };
  assert.equal(resolveTrickEndOutcome(2, 1, revealedContract, ['♣3', '♦4']), 'opponent');
  assert.equal(resolveTrickEndOutcome(3, 1, revealedContract, ['♣3', '♦4']), 'ally');
});

test('diffTableSoundEvents detects opponent disconnect, permanent leave, and rejoin (ignoring self)', () => {
  const base = baseSnapshot();
  const disconnected = baseSnapshot({
    players: base.players.map(p => (p.seat === 3 ? { ...p, disconnected: true } : p)),
  });
  const evDisc = diffTableSoundEvents(base, disconnected, 0);
  assert.deepEqual(evDisc, [{ type: 'opponent-leave', seat: 3, kind: 'disconnect' }]);

  const rejoined = baseSnapshot();
  const evRejoin = diffTableSoundEvents(disconnected, rejoined, 0);
  assert.deepEqual(evRejoin, [{ type: 'opponent-rejoin', seat: 3 }]);

  const abandoned = baseSnapshot({
    players: base.players.map(p => (p.seat === 4 ? { ...p, abandoned: true } : p)),
  });
  const evAbandon = diffTableSoundEvents(base, abandoned, 0);
  assert.deepEqual(evAbandon, [{ type: 'opponent-leave', seat: 4, kind: 'abandon' }]);

  // Self disconnect/abandon never fires opponent-leave
  const selfDisc = baseSnapshot({
    players: base.players.map(p => (p.seat === 0 ? { ...p, disconnected: true } : p)),
  });
  assert.deepEqual(diffTableSoundEvents(base, selfDisc, 0), []);
});

test('shouldPlayChatReceiveSound plays for incoming live messages and skips self echoes or blanks', () => {
  assert.equal(shouldPlayChatReceiveSound({ from: 'Bob', text: 'よろしく！', self: false }, 'Alice'), true);
  assert.equal(shouldPlayChatReceiveSound({ from: 'ゲスト', text: 'こんにちは', self: false }, 'ゲスト'), true);
  assert.equal(shouldPlayChatReceiveSound({ from: 'Alice', text: 'よろしく！', self: true }, 'Alice'), false);
  assert.equal(shouldPlayChatReceiveSound({ from: 'Alice', text: '   ', self: false }, 'Bob'), false);
  // Fallback when self flag is absent
  assert.equal(shouldPlayChatReceiveSound({ from: 'Bob', text: 'おつかれさま' }, 'Alice'), true);
  assert.equal(shouldPlayChatReceiveSound({ from: 'Alice', text: 'おつかれさま' }, 'Alice'), false);
});
