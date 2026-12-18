import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Play, RefreshCw, Target } from 'lucide-react';
import { apiUrl } from '../utils/network.ts';
import {
  SUITS,
  RANKS,
  FACE,
  defaultStrategy,
  legalCardsFor,
  shuffledDeck,
  sortHand,
} from '../game/constants.ts';
import type { BidSuit, Card, Rank, StrategyParams, Suit, TrickEntry } from '../game/constants.ts';
import {
  chooseCardToPlay,
  chooseDeputyCall,
  chooseDiscard,
  determineRole,
  winningEntry,
} from '../game/ai-tactics.ts';
import { PlayingCard } from './PlayingCard.tsx';

interface NapPlanLabViewProps {
  aiWeights: StrategyParams;
  onBack: () => void;
}

interface LabDeal {
  hands10: Card[][];
  kitty2: Card[];
}

function dealLabHands(): LabDeal {
  const deck = shuffledDeck();
  const hands10 = [0, 1, 2, 3, 4].map(() => sortHand(deck.splice(0, 10)));
  const kitty2 = deck.splice(0, 2);
  return { hands10, kitty2 };
}

interface RolloutResult {
  made: boolean;
  napPoints: number;
  allTakeLoss: boolean;
  bidNum: number;
  suit: BidSuit;
  callId: string;
  aiSuggestedBid: string;
  aiSuggestedDiscard: string[];
  aiSuggestedCall: string;
  deviationCount: number;
}

export function NapPlanLabView({ aiWeights, onBack }: NapPlanLabViewProps) {
  const params = useMemo(() => ({ ...defaultStrategy(), ...aiWeights }), [aiWeights]);
  const [deal, setDeal] = useState<LabDeal>(() => dealLabHands());
  const [bidNum, setBidNum] = useState(14);
  const [bidSuit, setBidSuit] = useState<BidSuit>('♠');
  const [discardIds, setDiscardIds] = useState<Set<string>>(new Set());
  const [callSuit, setCallSuit] = useState<Suit>('♠');
  const [callRank, setCallRank] = useState<Rank>('A');
  const [lastResult, setLastResult] = useState<RolloutResult | null>(null);
  const [stats, setStats] = useState<{ totalRuns: number; recent: Array<Record<string, any>> }>({ totalRuns: 0, recent: [] });

  const myHand12 = useMemo(() => sortHand([...deal.hands10[0], ...deal.kitty2]), [deal]);

  const fetchStats = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/nap-lab/learning-stats'));
      if (r.ok) {
        const d = await r.json();
        setStats({ totalRuns: Number(d.totalRuns) || 0, recent: Array.isArray(d.recent) ? d.recent : [] });
      }
    } catch {}
  }, []);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  const runSimulation = async () => {
    if (discardIds.size !== 2) return;
    const dropped = myHand12.filter(c => discardIds.has(c.id));
    const finalNapHand = sortHand(myHand12.filter(c => !discardIds.has(c.id)));
    const callId = `${callSuit}${callRank}`;
    if (dropped.some(c => c.id === callId)) return;

    const hands = [
      finalNapHand,
      ...deal.hands10.slice(1).map(h => h.slice()),
    ];
    const isOwn = finalNapHand.some(c => c.id === callId);
    const depSeat = isOwn ? 0 : hands.findIndex((h, idx) => idx > 0 && h.some(c => c.id === callId));

    const contract = {
      nap: 0,
      suit: bidSuit,
      num: bidNum,
      call: { suit: callSuit, rank: callRank, id: callId },
      solo: isOwn || depSeat < 0,
      deputy: depSeat >= 0 ? depSeat : 0,
      revealedCall: false,
    };

    // AI baseline comparison
    const aiRole = determineRole(deal.hands10[0], params);
    const aiDiscard = chooseDiscard(myHand12, bidSuit, { num: bidNum, params, seat: 0 }).map(c => c.id);
    const aiCall = chooseDeputyCall(finalNapHand, dropped, bidSuit, 3, bidNum, params, undefined, [], { seat: 0 });

    // Execute 10-trick AI rollout
    const points = [0, 0, 0, 0, 0];
    const playedCards: Array<Card & { seat: number }> = [];
    const voids: Array<Record<string, boolean>> = [{}, {}, {}, {}, {}];
    let leader = 0;

    for (let trickNo = 0; trickNo < 10; trickNo++) {
      const trick: TrickEntry[] = [];
      for (let off = 0; off < 5; off++) {
        const seat = (leader + off) % 5;
        const legal = legalCardsFor(hands[seat], trick, trickNo);
        const knownDeputy = contract.revealedCall
          ? contract.deputy
          : (seat === 0 ? contract.deputy : hands[seat].some(c => c.id === callId) ? seat : -1);
        const chosen = chooseCardToPlay({
          hand: hands[seat],
          legal,
          trick,
          trickNo,
          contract: { ...contract, deputy: knownDeputy },
          playedCards,
          voids,
          seat,
          deputy: knownDeputy,
          discardedKitty: seat === contract.nap ? dropped : dropped.filter(c => FACE.includes(c.rank)),
          isRevealed: contract.revealedCall,
          params,
          call: contract.call,
          points,
          players: hands.map(h => ({ handCount: h.length })),
        }) || legal[0];

        hands[seat] = hands[seat].filter(c => c.id !== chosen.id);
        trick.push({ seat, card: chosen });
        playedCards.push({ ...chosen, seat });
        if (trick.length > 1 && chosen.suit !== trick[0].card.suit) voids[seat][trick[0].card.suit] = true;
        if (chosen.id === callId) contract.revealedCall = true;
      }
      const w = winningEntry(contract, trickNo, trick)!;
      points[w.seat] += trick.filter(e => FACE.includes(e.card.rank)).length;
      leader = w.seat;
    }

    const napPoints = points[0] + (!contract.solo && contract.deputy !== 0 ? points[contract.deputy] : 0);
    const allTakeLoss = bidNum < 20 && napPoints === 20;
    const made = napPoints >= bidNum && !allTakeLoss;

    let deviationCount = 0;
    if (aiRole.bestSuit !== bidSuit) deviationCount++;
    if (!aiDiscard.every(id => discardIds.has(id))) deviationCount++;
    if (aiCall.id !== callId) deviationCount++;

    const res: RolloutResult = {
      made,
      napPoints,
      allTakeLoss,
      bidNum,
      suit: bidSuit,
      callId,
      aiSuggestedBid: `${aiRole.nScore ? Math.max(13, Math.min(20, Math.round(aiRole.nScore))) : 13}${aiRole.bestSuit}`,
      aiSuggestedDiscard: aiDiscard,
      aiSuggestedCall: aiCall.id,
      deviationCount,
    };
    setLastResult(res);

    try {
      await fetch(apiUrl('/api/nap-lab/save'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(res),
      });
      await fetchStats();
    } catch {}
  };

  const resetDeal = () => {
    setDeal(dealLabHands());
    setDiscardIds(new Set());
    setLastResult(null);
  };

  const callId = `${callSuit}${callRank}`;
  const invalidCall = discardIds.has(callId);

  return (
    <div className="min-h-[100dvh] pt-[calc(1.5rem+var(--safe-top))] pb-[calc(1.5rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:pl-[calc(2rem+var(--safe-left))] sm:pr-[calc(2rem+var(--safe-right))] max-w-5xl mx-auto">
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
          onClick={resetDeal}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#e1bc70]/40 bg-[#102f26] hover:bg-[#174135] text-xs font-bold text-[#f4d78e]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          配り直す
        </button>
      </div>

      <h1 className="font-display text-3xl sm:text-4xl font-bold text-white mb-5">NAPプランラボ</h1>

      {/* 12-card Hand Selection */}
      <section className="mb-5 p-4 sm:p-5 rounded-xl border border-[#e1bc70]/35 bg-[#0d2720]">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold text-white">手札12枚（2枚捨て）</h2>
          <span className="font-mono-num text-xs text-[#f4d78e] whitespace-nowrap">{discardIds.size} / 2</span>
        </div>
        <div className="grid grid-cols-6 sm:flex sm:flex-wrap gap-1.5 justify-items-center">
          {myHand12.map(c => {
            const selected = discardIds.has(c.id);
            return (
              <PlayingCard
                key={c.id}
                card={c}
                size="sm"
                playable
                selected={selected}
                onClick={() => {
                  setDiscardIds(prev => {
                    const next = new Set(prev);
                    if (next.has(c.id)) next.delete(c.id);
                    else if (next.size < 2) next.add(c.id);
                    return next;
                  });
                }}
              />
            );
          })}
        </div>
      </section>

      {/* Contract + Call Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-5">
        <section className="p-4 rounded-xl border border-white/10 bg-[#0b231c]">
          <h3 className="text-sm font-bold text-white mb-3">1. 宣言設定</h3>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {(['♣', '♦', '♥', '♠', 'NT'] as BidSuit[]).map(s => (
              <button
                key={s}
                type="button"
                onClick={() => setBidSuit(s)}
                className={`min-h-[40px] min-w-[44px] px-3 py-1.5 rounded border text-xs font-bold ${
                  bidSuit === s ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]' : 'border-white/15 bg-[#081a15] text-white'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setBidNum(n => Math.max(13, n - 1))}
              className="w-10 h-10 rounded border border-white/15 bg-[#081a15] text-white font-bold text-base"
            >
              -
            </button>
            <span className="font-mono-num text-xl font-bold text-[#f4d78e] w-16 text-center">
              {bidNum}{bidSuit}
            </span>
            <button
              type="button"
              onClick={() => setBidNum(n => Math.min(20, n + 1))}
              className="w-10 h-10 rounded border border-white/15 bg-[#081a15] text-white font-bold text-base"
            >
              +
            </button>
          </div>
        </section>

        <section className="p-4 rounded-xl border border-white/10 bg-[#0b231c]">
          <h3 className="text-sm font-bold text-white mb-3">2. 副官指名</h3>
          <div className="flex flex-wrap gap-1.5 mb-2">
            {SUITS.map(s => (
              <button
                key={s}
                type="button"
                onClick={() => setCallSuit(s)}
                className={`min-h-[40px] min-w-[44px] px-3 py-1 rounded border text-xs font-bold ${
                  callSuit === s ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]' : 'border-white/15 bg-[#081a15] text-white'
                }`}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {RANKS.map(r => (
              <button
                key={r}
                type="button"
                onClick={() => setCallRank(r)}
                className={`min-w-[36px] min-h-[36px] sm:min-w-[28px] sm:min-h-[28px] px-1.5 py-1 rounded border text-[11px] font-bold ${
                  callRank === r ? 'border-[#e1bc70] bg-[#e1bc70]/20 text-[#f4d78e]' : 'border-white/15 bg-[#081a15] text-[#dce6e0]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          {invalidCall && <div className="text-xs text-[#ff9e82] mt-2">捨て札に選んだカードは指名できません。</div>}
        </section>
      </div>

      <div className="flex justify-center mb-6">
        <button
          type="button"
          disabled={discardIds.size !== 2 || invalidCall}
          onClick={runSimulation}
          className="min-h-[48px] w-full sm:w-auto flex items-center justify-center gap-2 px-7 py-3 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-40 text-[#0c2019] font-bold text-sm"
        >
          <Play className="w-4 h-4" />
          検証を実行
        </button>
      </div>

      {/* Simulation Outcome + History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="p-5 rounded-xl border border-white/10 bg-[#0b231c]">
          <h3 className="text-sm font-bold text-white flex items-center gap-2 mb-3">
            <Target className="w-4 h-4 text-[#e1bc70]" />
            結果
          </h3>
          {!lastResult ? (
            <p className="text-xs text-[#869c91] py-6">未実行</p>
          ) : (
            <div className="space-y-2 text-xs">
              <div className={`text-base font-bold ${lastResult.made ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}`}>
                {lastResult.allTakeLoss
                  ? '全部取り負け'
                  : lastResult.made
                    ? `成功（${lastResult.napPoints} / ${lastResult.bidNum}点）`
                    : `失敗（${lastResult.napPoints} / ${lastResult.bidNum}点）`}
              </div>
              <div className="p-3 rounded-lg bg-[#081a15] border border-white/5 space-y-1 text-[#dce6e0]">
                <div>副官指名: <strong className="text-white">{lastResult.callId}</strong></div>
                <div>AI宣言: <strong className="text-[#f4d78e]">{lastResult.aiSuggestedBid}</strong></div>
                <div>AI捨て札: <strong className="text-[#83e3b4]">{lastResult.aiSuggestedDiscard.join(' ')}</strong></div>
                <div>AI指名: <strong className="text-[#83e3b4]">{lastResult.aiSuggestedCall}</strong></div>
                <div>AIとの差: <strong className="font-mono-num text-[#f4d78e]">{lastResult.deviationCount} / 3</strong></div>
              </div>
            </div>
          )}
        </section>

        <section className="p-5 rounded-xl border border-white/10 bg-[#0b231c]">
          <h3 className="text-sm font-bold text-white mb-3">
            履歴（{stats.totalRuns}件）
          </h3>
          {stats.recent.length === 0 ? (
            <p className="text-xs text-[#869c91] py-6">履歴なし</p>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto emerald-scroll text-xs">
              {stats.recent.map((r, i) => (
                <div key={i} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#081a15]">
                  <span className="font-mono-num text-white">
                    {r.bidNum}{r.suit} · 副官 {r.callId}
                  </span>
                  <span className={r.made ? 'text-[#83e3b4] font-bold' : 'text-[#ff9e82] font-bold'}>
                    {r.made ? `成功 (${r.napPoints}点)` : `失敗 (${r.napPoints}点)`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
