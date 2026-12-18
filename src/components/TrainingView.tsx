import { useMemo, useState } from 'react';
import { ArrowLeft, RefreshCw, Sparkles, Check } from 'lucide-react';
import { apiUrl } from '../utils/network.ts';
import {
  SUITS,
  SV,
  FACE,
  defaultStrategy,
  legalCardsFor,
  shuffledDeck,
  sortHand,
} from '../game/constants.ts';
import type { BidSuit, Card, StrategyParams, TrickEntry } from '../game/constants.ts';
import {
  chooseCardToPlay,
  chooseDeputyCall,
  chooseDiscard,
  decideNextBid,
  determineRole,
  getStateHash,
  winningEntry,
} from '../game/ai-tactics.ts';
import { PlayingCard } from './PlayingCard.tsx';

interface TrainingViewProps {
  aiWeights: StrategyParams;
  onBack: () => void;
}

interface SandboxState {
  hands: Card[][];
  kitty: Card[];
  contract: {
    nap: number;
    suit: BidSuit;
    num: number;
    call: Card | null;
    solo: boolean;
    deputy: number;
    revealedCall: boolean;
  };
  trick: TrickEntry[];
  trickNo: number;
  activeSeat: number;
  playedCards: Array<Card & { seat: number }>;
  voids: Array<Record<string, boolean>>;
  points: number[];
  discardedKitty: Card[];
}

function createSandbox(params: StrategyParams): SandboxState {
  const deck = shuffledDeck();
  const hands = [0, 1, 2, 3, 4].map(() => sortHand(deck.splice(0, 10)));
  const kitty = deck.splice(0, 2);

  // Determine strongest opener via progressive auction role analysis
  let bestSeat = 0;
  let bestScore = -1;
  let bestSuit: BidSuit = '♠';
  let bestNum = 13;
  for (let s = 0; s < 5; s++) {
    const role = determineRole(hands[s], params);
    const open = decideNextBid(hands[s], { num: 12, suit: '', player: -1 }, role, params, [], { mySeat: s, openKitty: kitty });
    const score = role.nScore ?? 0;
    if (open.type === 'BID' && score > bestScore) {
      bestScore = score;
      bestSeat = s;
      bestSuit = open.suit as BidSuit;
      bestNum = Math.min(16, Math.max(13, open.properBid || open.num));
    }
  }

  hands[bestSeat] = sortHand([...hands[bestSeat], ...kitty]);
  const dropped = chooseDiscard(hands[bestSeat], bestSuit, { num: bestNum, params, seat: bestSeat });
  const dropIds = new Set(dropped.map(c => c.id));
  hands[bestSeat] = sortHand(hands[bestSeat].filter(c => !dropIds.has(c.id)));
  const call = chooseDeputyCall(hands[bestSeat], dropped, bestSuit, 3, bestNum, params, undefined, [], { seat: bestSeat });
  const depIdx = hands.findIndex((h, idx) => idx !== bestSeat && h.some(c => c.id === call.id));

  return {
    hands,
    kitty: [],
    contract: {
      nap: bestSeat,
      suit: bestSuit,
      num: bestNum,
      call,
      solo: depIdx < 0,
      deputy: depIdx >= 0 ? depIdx : bestSeat,
      revealedCall: false,
    },
    trick: [],
    trickNo: 0,
    activeSeat: bestSeat,
    playedCards: [],
    voids: [{}, {}, {}, {}, {}],
    points: [0, 0, 0, 0, 0],
    discardedKitty: dropped,
  };
}

export function TrainingView({ aiWeights, onBack }: TrainingViewProps) {
  const params = useMemo(() => ({ ...defaultStrategy(), ...aiWeights }), [aiWeights]);
  const [sandbox, setSandbox] = useState<SandboxState>(() => createSandbox(params));
  const [teachStatus, setTeachStatus] = useState<string | null>(null);

  const activeHand = sandbox.hands[sandbox.activeSeat] || [];
  const legal = useMemo(
    () => (activeHand.length ? legalCardsFor(activeHand, sandbox.trick, sandbox.trickNo) : []),
    [activeHand, sandbox.trick, sandbox.trickNo],
  );

  const aiRecommendation = useMemo(() => {
    if (!legal.length) return null;
    const ctx: any = {
      hand: activeHand,
      legal,
      trick: sandbox.trick,
      trickNo: sandbox.trickNo,
      contract: sandbox.contract,
      playedCards: sandbox.playedCards,
      voids: sandbox.voids,
      seat: sandbox.activeSeat,
      deputy: sandbox.contract.deputy,
      discardedKitty: sandbox.activeSeat === sandbox.contract.nap
        ? sandbox.discardedKitty
        : sandbox.discardedKitty.filter(k => FACE.includes(k.rank)),
      isRevealed: sandbox.contract.revealedCall,
      params,
      call: sandbox.contract.call,
      points: sandbox.points,
      players: sandbox.hands.map(h => ({ handCount: h.length })),
    };
    const card = chooseCardToPlay(ctx) || legal[0];
    const hash = getStateHash(ctx);
    return { card, hash };
  }, [activeHand, legal, sandbox, params]);

  const roleSummary = useMemo(() => {
    return sandbox.hands.map((h, seat) => {
      const r = determineRole(h, params);
      const roleLabel = seat === sandbox.contract.nap
        ? 'ナポレオン'
        : (!sandbox.contract.solo && seat === sandbox.contract.deputy)
          ? '副官'
          : '連合軍';
      return { seat, roleLabel, aiRole: r.role, nScore: r.nScore ?? 0, bestSuit: r.bestSuit };
    });
  }, [sandbox, params]);

  const playCardInSandbox = async (card: Card, recordAsLesson: boolean) => {
    if (recordAsLesson && aiRecommendation) {
      try {
        await fetch(apiUrl('/api/ai/learn'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            stateExp: [{ hash: aiRecommendation.hash, rates: { [card.id]: 1 }, samples: 1 }],
          }),
        });
        setTeachStatus(`Seat ${sandbox.activeSeat} の「${card.id}」を指導データとして記録しました。`);
      } catch {
        setTeachStatus('指導データの保存に失敗しました。');
      }
    }

    setSandbox(prev => {
      const seat = prev.activeSeat;
      const nextHands = prev.hands.map((h, i) => (i === seat ? h.filter(c => c.id !== card.id) : h));
      const nextTrick = [...prev.trick, { seat, card }];
      const nextPlayed = [...prev.playedCards, { ...card, seat }];
      const revealed = prev.contract.revealedCall || prev.contract.call?.id === card.id;
      const nextVoids = prev.voids.map(v => ({ ...v }));
      if (nextTrick.length > 1 && card.suit !== nextTrick[0].card.suit) {
        nextVoids[seat][nextTrick[0].card.suit] = true;
      }

      if (nextTrick.length < 5) {
        return {
          ...prev,
          hands: nextHands,
          trick: nextTrick,
          playedCards: nextPlayed,
          voids: nextVoids,
          contract: { ...prev.contract, revealedCall: revealed },
          activeSeat: (seat + 1) % 5,
        };
      }

      const w = winningEntry(prev.contract, prev.trickNo, nextTrick)!;
      const facePts = nextTrick.filter(e => ['10', 'J', 'Q', 'K', 'A'].includes(e.card.rank)).length;
      const nextPoints = prev.points.slice();
      nextPoints[w.seat] += facePts;
      const nextTrickNo = prev.trickNo + 1;

      if (nextTrickNo >= 10) {
        return createSandbox(params);
      }
      return {
        ...prev,
        hands: nextHands,
        trick: [],
        trickNo: nextTrickNo,
        playedCards: nextPlayed,
        voids: nextVoids,
        points: nextPoints,
        contract: { ...prev.contract, revealedCall: revealed },
        activeSeat: w.seat,
      };
    });
  };

  return (
    <div className="min-h-[100dvh] pt-[calc(1.5rem+var(--safe-top))] pb-[calc(1.5rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:pl-[calc(2rem+var(--safe-left))] sm:pr-[calc(2rem+var(--safe-right))] max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-4 mb-5">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-sm text-[#cbd8d1] hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          機能メニューへ
        </button>

        <button
          type="button"
          onClick={() => {
            setTeachStatus(null);
            setSandbox(createSandbox(params));
          }}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#e1bc70]/40 bg-[#102f26] hover:bg-[#174135] text-xs font-bold text-[#f4d78e]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          配り直す
        </button>
      </div>

      <h1 className="font-display text-3xl sm:text-4xl font-bold text-white mb-5">AI指導</h1>

      {/* Contract & AI Recommendation Strip */}
      <div className="mb-5 p-4 rounded-xl border border-[#e1bc70]/35 bg-[#0d2720] flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="text-xs sm:text-sm text-[#dce8e0] flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            契約: <strong className="font-mono-num text-[#f4d78e]">{sandbox.contract.num}{sandbox.contract.suit}</strong>
          </span>
          <span>ナポレオン: <strong className="text-white">Seat {sandbox.contract.nap}</strong></span>
          <span>副官札: <strong className="text-[#83e3b4]">{sandbox.contract.call?.id}</strong></span>
          <span className="font-mono-num">第{sandbox.trickNo + 1}トリック · 手番 Seat {sandbox.activeSeat}</span>
        </div>

        {aiRecommendation && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
            <span className="text-xs text-[#83e3b4] flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" />
              AI推奨: <strong className="text-white text-sm">{aiRecommendation.card.id}</strong>
            </span>
            <button
              type="button"
              onClick={() => playCardInSandbox(aiRecommendation.card, false)}
              className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs whitespace-nowrap"
            >
              推奨手で進める
            </button>
          </div>
        )}
      </div>

      {teachStatus && (
        <div className="mb-4 px-4 py-2.5 rounded-lg border border-[#83e3b4]/40 bg-[#0d2f24] text-xs text-[#83e3b4] flex items-center gap-2">
          <Check className="w-4 h-4 shrink-0" />
          <span>{teachStatus}</span>
        </div>
      )}

      {/* Current Trick */}
      <section className="mb-5 p-4 rounded-xl border border-white/10 bg-[#081a15]">
        <div className="text-xs font-bold text-[#e1bc70] mb-2">場</div>
        {sandbox.trick.length === 0 ? (
          <div className="text-xs text-[#8ba095] py-2">リード: Seat {sandbox.activeSeat}</div>
        ) : (
          <div className="flex flex-wrap gap-3">
            {sandbox.trick.map((t, i) => (
              <div key={i} className="flex flex-col items-center gap-1">
                <PlayingCard card={t.card} size="xs" />
                <span className="text-[10px] font-mono-num text-[#b5c7bd]">Seat {t.seat}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* All 5 Open Hands */}
      <div className="grid grid-cols-1 gap-3">
        {sandbox.hands.map((hand, seat) => {
          const isTurn = sandbox.activeSeat === seat;
          const info = roleSummary[seat];
          const legalSet = new Set(isTurn ? legal.map(c => c.id) : []);
          return (
            <section
              key={seat}
              className={`p-4 rounded-xl border transition-colors ${
                isTurn ? 'border-[#e1bc70] bg-[#102e25]' : 'border-white/10 bg-[#0b231c]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5 text-xs">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-num font-bold text-[#f4d78e]">Seat {seat}</span>
                  <span className="font-bold text-white">{info.roleLabel}</span>
                  <span className="text-[#95aaa0]">
                    {info.aiRole} ({info.nScore.toFixed(1)}, {info.bestSuit})
                  </span>
                </div>
                <span className="font-mono-num text-[#b5c7bd]">獲得 {sandbox.points[seat]}点 · {hand.length}枚</span>
              </div>

              <div className="grid grid-cols-5 sm:flex sm:flex-wrap gap-1.5 justify-items-center">
                {hand.map(c => {
                  const canPlay = isTurn && legalSet.has(c.id);
                  const isRec = isTurn && aiRecommendation?.card.id === c.id;
                  return (
                    <PlayingCard
                      key={c.id}
                      card={c}
                      size="sm"
                      playable={canPlay}
                      selected={isRec}
                      disabled={isTurn && !canPlay}
                      onClick={canPlay ? () => playCardInSandbox(c, true) : undefined}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
