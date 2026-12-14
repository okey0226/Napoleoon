import { useMemo, useState } from 'react';
import { Layers, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react';
import {
  SUITS,
  sameColorSuitOf,
  type BidSuit,
  type Suit,
} from '../game/constants.ts';
import {
  COMBO_ARCHETYPE_PRESETS,
  analyzeSuitComboPanel,
  getSuitLadderIds,
  type ComboArchetypePreset,
} from '../game/combo-simulator.ts';
import {
  computeWinThresholdStats,
  formatApproxOdds,
  normalizeEvBarPercent,
} from '../utils/strategyLabVisuals.ts';
import { ComboChartsSection } from './ComboChartsSection.tsx';
import { LabSummaryHeader } from './LabSummaryHeader.tsx';

const RED_SUITS = new Set<Suit>(['♥', '♦']);
const CONTRACT_OPTIONS: Array<{ value: BidSuit; label: string }> = [
  { value: 'NT', label: 'NT' },
  { value: '♠', label: '切札 ♠' },
  { value: '♥', label: '切札 ♥' },
  { value: '♦', label: '切札 ♦' },
  { value: '♣', label: '切札 ♣' },
];
const TRICK_OPTIONS = [
  { value: 0, label: '1T目（セイム2無効）' },
  { value: 1, label: '2T目（セイム2有効）' },
  { value: 3, label: '4T目' },
  { value: 5, label: '6T目' },
];

function suitColorOnCard(suit: Suit): string {
  return RED_SUITS.has(suit) ? 'text-[#dc2626]' : 'text-[#0f172a]';
}

function suitColorOnDark(suit: Suit): string {
  return RED_SUITS.has(suit) ? 'text-[#f87171]' : 'text-[#e2ece7]';
}

function formatPct(p: number): string {
  return `${(Math.min(1, Math.max(0, p)) * 100).toFixed(1)}%`;
}

function cardRoleHint(id: string, suit: Suit, contractSuit: BidSuit): string {
  if (contractSuit !== 'NT' && suit === contractSuit) {
    if (id === `${contractSuit}J`) return '正J';
    if (id === `${sameColorSuitOf(contractSuit)}J`) return '裏J';
  }
  if (id === '♠A') return 'マイティ';
  if (id.slice(1) === '2') return 'セイム2';
  return '';
}

export function ComboAnalysisPanel() {
  const initialPreset = COMBO_ARCHETYPE_PRESETS[0];

  const [activePresetId, setActivePresetId] = useState<string | null>(initialPreset.id);
  const [suit, setSuit] = useState<Suit>(initialPreset.suit);
  const [contractSuit, setContractSuit] = useState<BidSuit>(initialPreset.contractSuit);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>(initialPreset.selectedCardIds);
  const [seenCardIds, setSeenCardIds] = useState<string[]>(initialPreset.seenCardIds);
  const [trickNo, setTrickNo] = useState<number>(initialPreset.trickNo);
  const [enemyVoidCount, setEnemyVoidCount] = useState<number>(initialPreset.enemyVoidCount);
  const [outsideEntries, setOutsideEntries] = useState<number>(initialPreset.outsideEntries);
  const [kittyUnseenCount, setKittyUnseenCount] = useState<0 | 2>(initialPreset.kittyUnseenCount);
  const [inputMode, setInputMode] = useState<'hand' | 'seen'>('hand');

  const ladderIds = useMemo(() => getSuitLadderIds(suit, contractSuit), [suit, contractSuit]);

  const analysis = useMemo(
    () =>
      analyzeSuitComboPanel({
        suit,
        selectedCardIds,
        seenCardIds,
        contractSuit,
        trickNo,
        enemyVoidCount,
        outsideEntries,
        kittyUnseenCount,
        simTrials: 4000,
      }),
    [suit, selectedCardIds, seenCardIds, contractSuit, trickNo, enemyVoidCount, outsideEntries, kittyUnseenCount],
  );

  const selectedSet = useMemo(() => new Set(analysis.orderedHandIds), [analysis.orderedHandIds]);
  const seenSet = useMemo(() => new Set(analysis.seenSuitIds), [analysis.seenSuitIds]);
  const threatIdSet = useMemo(
    () => new Set(analysis.establishment.missingThreats.map(c => c.id)),
    [analysis.establishment.missingThreats],
  );

  const applyPreset = (preset: ComboArchetypePreset) => {
    setActivePresetId(preset.id);
    setSuit(preset.suit);
    setContractSuit(preset.contractSuit);
    setSelectedCardIds([...preset.selectedCardIds]);
    setSeenCardIds([...preset.seenCardIds]);
    setTrickNo(preset.trickNo);
    setEnemyVoidCount(preset.enemyVoidCount);
    setOutsideEntries(preset.outsideEntries);
    setKittyUnseenCount(preset.kittyUnseenCount);
    setInputMode('hand');
  };

  const handleSuitChange = (nextSuit: Suit) => {
    if (nextSuit === suit) return;
    setActivePresetId(null);
    // Translate current ranks onto the newly chosen suit so users can switch suits effortlessly
    const nextLadder = new Set(getSuitLadderIds(nextSuit, contractSuit));
    const mappedHand = selectedCardIds
      .map(id => `${nextSuit}${id.slice(1)}`)
      .filter(id => nextLadder.has(id));
    const mappedSeen = seenCardIds
      .map(id => `${nextSuit}${id.slice(1)}`)
      .filter(id => nextLadder.has(id) && !mappedHand.includes(id));
    setSuit(nextSuit);
    setSelectedCardIds(mappedHand.length > 0 ? mappedHand : [`${nextSuit}A`, `${nextSuit}K`, `${nextSuit}10`, `${nextSuit}7`, `${nextSuit}4`].filter(id => nextLadder.has(id)));
    setSeenCardIds(mappedSeen);
  };

  const handleContractChange = (nextContract: BidSuit) => {
    setActivePresetId(null);
    setContractSuit(nextContract);
    const nextLadder = new Set(getSuitLadderIds(suit, nextContract));
    setSelectedCardIds(prev => prev.filter(id => nextLadder.has(id)));
    setSeenCardIds(prev => prev.filter(id => nextLadder.has(id)));
  };

  const handleCardToggle = (cardId: string) => {
    setActivePresetId(null);
    if (inputMode === 'hand') {
      if (selectedSet.has(cardId)) {
        setSelectedCardIds(prev => prev.filter(id => id !== cardId));
      } else {
        setSeenCardIds(prev => prev.filter(id => id !== cardId));
        setSelectedCardIds(prev => [...prev, cardId]);
      }
    } else {
      if (seenSet.has(cardId)) {
        setSeenCardIds(prev => prev.filter(id => id !== cardId));
      } else {
        setSelectedCardIds(prev => prev.filter(id => id !== cardId));
        setSeenCardIds(prev => [...prev, cardId]);
      }
    }
  };

  const handleClearHand = () => {
    setActivePresetId(null);
    setSelectedCardIds([]);
    setSeenCardIds([]);
  };

  const { runout, establishment, leadOrder, distribution, simulation } = analysis;
  const hasCards = analysis.orderedHandIds.length > 0;

  const winStats = useMemo(
    () => computeWinThresholdStats(simulation.trickWinDistribution, analysis.orderedHandIds.length),
    [simulation.trickWinDistribution, analysis.orderedHandIds.length],
  );

  const leadEvBounds = useMemo(() => {
    if (leadOrder.options.length === 0) return { min: 0, max: 1 };
    const vals = leadOrder.options.map(o => o.compositeEV);
    return { min: Math.min(...vals), max: Math.max(...vals) };
  }, [leadOrder.options]);

  return (
    <section
      aria-labelledby="combo-analysis-heading"
      className="mb-6 p-5 sm:p-6 rounded-xl border border-[#e1bc70]/35 bg-[#0b231c]"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-white/10">
        <div>
          <h2
            id="combo-analysis-heading"
            className="text-lg sm:text-xl font-bold text-white flex items-center gap-2"
          >
            <Layers className="w-5 h-5 text-[#83e3b4] shrink-0" />
            コンボ分析パネル（スート回し切り・相手札落ちシミュレーター）
          </h2>
          <p className="text-xs text-[#9cb5a9] mt-1">
            選択スートの長さ・札構成から超幾何厳密コンボと4,000回相手札落ちシミュレーションで期待トリック数を算出
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClearHand}
            className="min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#081a15] hover:border-white/30 text-xs font-semibold text-[#cbd8d1] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            手札クリア
          </button>
          <button
            type="button"
            onClick={() => applyPreset(initialPreset)}
            className="min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#081a15] hover:border-[#e1bc70]/50 text-xs font-semibold text-[#e1bc70] hover:text-[#f4d78e] transition-colors whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            AK10初期値
          </button>
        </div>
      </div>

      {/* 3-Part Visual Summary Header */}
      <LabSummaryHeader
        testIdPrefix="combo-summary"
        whatLabel="スート回し切り・相手札落ち確率"
        whatText="選択スートの自手・既出・相手未出から、超幾何厳密計算で期待勝利数と上位札ドロップ昇格率を求め、4,000回試行でk勝以上の達成率分布を算出します。"
        resultHeadline={
          hasCards
            ? `厳密期待 ${runout.expectedTotalRunoutWins.toFixed(2)}勝 / ${runout.myLength}枚`
            : '手札未選択（札を選んで分析）'
        }
        resultTone={
          !hasCards
            ? 'neutral'
            : runout.expectedTotalRunoutWins >= runout.myLength * 0.7
              ? 'good'
              : 'gold'
        }
        resultDetail={
          hasCards
            ? `4,000回試行平均 ${simulation.simExpectedRunoutTricks.toFixed(2)}勝 · 1勝以上 ${formatPct(winStats.atLeastOneProb)} · 全${runout.myLength}勝完走 ${formatPct(winStats.fullSweepProb)}`
            : '上のスートカード列をクリックして手札を指定するか、プリセットを選択してください。'
        }
        premiseItems={[
          {
            label: 'スート / 契約',
            value: `${suit} · ${contractSuit === 'NT' ? 'NT' : `切札${contractSuit}`}`,
          },
          {
            label: '進行 / 裏札',
            value: `${trickNo + 1}T目 · ${kittyUnseenCount === 0 ? 'ナポ(裏0)' : '連合(裏2)'}`,
          },
          {
            label: '手札 / 既出 / 未出',
            value: `${analysis.orderedHandIds.length} / ${analysis.seenSuitIds.length} / ${analysis.unseenSuitIds.length}枚`,
          },
          {
            label: 'ボイド / エントリー',
            value: `${enemyVoidCount}人 · 外${outsideEntries}回`,
          },
        ]}
      />

      {/* Archetype Presets */}
      <div className="mt-4">
        <div className="text-xs font-semibold text-[#9cb5a9] mb-2">代表的なスート構成プリセット</div>
        <div
          role="group"
          aria-label="コンボ分析プリセット"
          className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[#071813] border border-white/10"
        >
          {COMBO_ARCHETYPE_PRESETS.map(preset => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => applyPreset(preset)}
                className={`min-h-[40px] px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#e1bc70] text-[#0c2019] font-bold shadow-sm'
                    : 'text-[#c4d5cc] hover:text-white hover:bg-white/5'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Suit + Contract + Input Mode Controls */}
      <div className="mt-4 pt-4 border-t border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Suit Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#9cb5a9] whitespace-nowrap">対象スート:</span>
            <div role="group" aria-label="対象スート" className="flex items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10">
              {SUITS.map(s => {
                const active = suit === s;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={active}
                    aria-label={`対象スート ${s}`}
                    onClick={() => handleSuitChange(s)}
                    className={`min-h-[36px] min-w-[40px] px-2.5 py-1 rounded-md text-sm font-bold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#1a4738] text-white border border-[#83e3b4]/50'
                        : 'text-[#9eb5aa] hover:bg-white/5'
                    }`}
                  >
                    <span className={active ? '' : suitColorOnDark(s)}>{s}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Contract Selector */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#9cb5a9] whitespace-nowrap">契約:</span>
            <div role="group" aria-label="契約種別" className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10">
              {CONTRACT_OPTIONS.map(opt => {
                const active = contractSuit === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleContractChange(opt.value)}
                    className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#e1bc70]/25 text-[#f4d78e] border border-[#e1bc70]/55'
                        : 'text-[#9eb5aa] hover:text-white hover:bg-white/5'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Click Mode Toggle (Hand vs Seen Cards) */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs font-semibold text-[#9cb5a9] whitespace-nowrap">札クリック操作:</span>
          <div role="group" aria-label="カード入力モード" className="flex items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10">
            <button
              type="button"
              aria-pressed={inputMode === 'hand'}
              onClick={() => setInputMode('hand')}
              className={`min-h-[36px] px-3 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                inputMode === 'hand'
                  ? 'bg-[#83e3b4]/20 text-[#83e3b4] border border-[#83e3b4]/50'
                  : 'text-[#9eb5aa] hover:text-white'
              }`}
            >
              手札に追加/解除
            </button>
            <button
              type="button"
              aria-pressed={inputMode === 'seen'}
              onClick={() => setInputMode('seen')}
              className={`min-h-[36px] px-3 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                inputMode === 'seen'
                  ? 'bg-[#f4d78e]/20 text-[#f4d78e] border border-[#f4d78e]/50'
                  : 'text-[#9eb5aa] hover:text-white'
              }`}
            >
              既出札を指定
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Card Rack (Full Suit Ladder) */}
      <div className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs">
          <div className="text-[#cbd8d1] font-semibold">
            {suit}スートのカード構成（左が強い順・クリックで{inputMode === 'hand' ? '手札' : '既出札'}を切替）
          </div>
          <div className="font-mono-num text-[#9cb5a9] flex items-center gap-2">
            <span>
              手札 <strong className="text-white">{analysis.orderedHandIds.length}枚</strong>
            </span>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span>
              既出 <strong className="text-[#f4d78e]">{analysis.seenSuitIds.length}枚</strong>
            </span>
            <span aria-hidden="true" className="text-white/25">·</span>
            <span>
              相手未出 <strong className="text-[#83e3b4]">{analysis.unseenSuitIds.length}枚</strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 py-2" role="group" aria-label={`${suit}スートカード選択`}>
          {ladderIds.map(id => {
            const cSuit = id[0] as Suit;
            const cRank = id.slice(1);
            const inHand = selectedSet.has(id);
            const isSeen = seenSet.has(id);
            const isThreat = !inHand && !isSeen && threatIdSet.has(id);
            const roleHint = cardRoleHint(id, suit, contractSuit);
            const statusLabel = inHand ? '手札' : isSeen ? '既出' : isThreat ? '脅威' : roleHint;

            return (
              <button
                key={id}
                type="button"
                aria-pressed={inputMode === 'hand' ? inHand : isSeen}
                aria-label={`${id}（${inHand ? '手札' : isSeen ? '既出' : isThreat ? '未出の上位脅威札' : '未出'}）を${inputMode === 'hand' ? '手札切替' : '既出切替'}`}
                onClick={() => handleCardToggle(id)}
                className={`relative flex flex-col items-center justify-between w-[52px] h-[74px] rounded-lg px-1.5 py-1.5 transition-transform duration-150 cursor-pointer shrink-0 select-none ${
                  inHand
                    ? 'bg-white ring-2 ring-[#e1bc70] shadow-[0_6px_16px_rgba(225,188,112,0.26)] -translate-y-1'
                    : isSeen
                      ? 'bg-[#071813] border border-dashed border-white/20 opacity-50 hover:opacity-80'
                      : isThreat
                        ? 'bg-[#1f181a] border border-[#f87171]/55 hover:border-[#f87171] hover:-translate-y-0.5'
                        : 'bg-[#0e2a21] border border-white/15 hover:border-[#83e3b4]/50 hover:-translate-y-0.5'
                }`}
              >
                <span
                  className={`self-start font-mono-num text-[11px] font-extrabold leading-none ${
                    inHand ? suitColorOnCard(cSuit) : isSeen ? 'text-[#7c9489] line-through' : suitColorOnDark(cSuit)
                  }`}
                >
                  {cRank}
                </span>
                <span
                  className={`text-lg leading-none ${
                    inHand ? suitColorOnCard(cSuit) : isSeen ? 'text-[#7c9489]' : suitColorOnDark(cSuit)
                  }`}
                  aria-hidden="true"
                >
                  {cSuit}
                </span>
                <span
                  className={`text-[9px] font-bold leading-none whitespace-nowrap ${
                    inHand
                      ? 'text-[#9a6b12]'
                      : isSeen
                        ? 'text-[#9eb5aa]'
                        : isThreat
                          ? 'text-[#fca5a5]'
                          : 'text-[#83e3b4]/75'
                  }`}
                >
                  {statusLabel || '未出'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Context Tuning Strip */}
      <div className="mt-3 pt-3.5 border-t border-white/10 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-xs">
        <div className="flex items-center gap-1.5 text-[#9cb5a9] font-semibold">
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#83e3b4]" />
          <span>局面条件</span>
        </div>

        {/* Trick No */}
        <div className="flex flex-wrap items-center gap-1">
          {TRICK_OPTIONS.map(opt => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={trickNo === opt.value}
              onClick={() => setTrickNo(opt.value)}
              className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                trickNo === opt.value
                  ? 'bg-[#1a4738] text-white border border-[#83e3b4]/45'
                  : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Known Enemy Voids */}
        <div className="flex items-center gap-1.5">
          <span className="text-[#9cb5a9] whitespace-nowrap">既知ボイド:</span>
          {[0, 1, 2, 3].map(v => (
            <button
              key={v}
              type="button"
              aria-pressed={enemyVoidCount === v}
              onClick={() => setEnemyVoidCount(v)}
              className={`min-h-[34px] min-w-[34px] px-2 py-1 rounded-md font-mono-num text-xs font-semibold transition-colors cursor-pointer ${
                enemyVoidCount === v
                  ? 'bg-[#e1bc70]/25 text-[#f4d78e] border border-[#e1bc70]/55'
                  : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
              }`}
            >
              {v}人
            </button>
          ))}
        </div>

        {/* Outside Entries */}
        <div className="flex items-center gap-1.5">
          <span className="text-[#9cb5a9] whitespace-nowrap">外エントリー:</span>
          {[0, 1, 2, 3].map(e => (
            <button
              key={e}
              type="button"
              aria-pressed={outsideEntries === e}
              onClick={() => setOutsideEntries(e)}
              className={`min-h-[34px] min-w-[34px] px-2 py-1 rounded-md font-mono-num text-xs font-semibold transition-colors cursor-pointer ${
                outsideEntries === e
                  ? 'bg-[#1a4738] text-[#83e3b4] border border-[#83e3b4]/50'
                  : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
              }`}
            >
              {e}回
            </button>
          ))}
        </div>

        {/* Kitty Viewpoint */}
        <div className="flex items-center gap-1.5">
          <span className="text-[#9cb5a9] whitespace-nowrap">裏札:</span>
          {([
            { val: 0 as const, label: 'ナポ(裏0)' },
            { val: 2 as const, label: '連合(裏2)' },
          ]).map(k => (
            <button
              key={k.val}
              type="button"
              aria-pressed={kittyUnseenCount === k.val}
              onClick={() => setKittyUnseenCount(k.val)}
              className={`min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                kittyUnseenCount === k.val
                  ? 'bg-[#1a4738] text-white border border-[#83e3b4]/45'
                  : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>

      {/* Analysis Output or Empty State */}
      {!hasCards ? (
        <div className="mt-5 py-10 px-4 rounded-lg bg-[#081a15] border border-white/10 text-center">
          <p className="text-sm text-[#cbd8d1] font-semibold">
            分析対象のスート札が選択されていません
          </p>
          <p className="text-xs text-[#9cb5a9] mt-1">
            上のカード列から手持ちの札をクリックして追加するか、定番プリセットを読み込んでください。
          </p>
          <button
            type="button"
            onClick={() => applyPreset(initialPreset)}
            className="mt-4 min-h-[40px] px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs cursor-pointer"
          >
            NT ♣AK1074 を読み込む
          </button>
        </div>
      ) : (
        <>
          {/* 4-Column Primary KPI Strip */}
          <div className="mt-5 grid grid-cols-2 lg:grid-cols-4 gap-px bg-white/10 rounded-lg overflow-hidden border border-white/10">
            <div className="p-3.5 bg-[#081a15]">
              <div className="text-[11px] text-[#9cb5a9]">回し切り期待トリック数</div>
              <div className="font-mono-num tabular-nums text-2xl font-bold text-[#83e3b4] mt-1">
                {runout.expectedTotalRunoutWins.toFixed(2)}
                <span className="text-sm text-[#9cb5a9] font-normal"> / {runout.myLength}周</span>
              </div>
              <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1">
                シミュ平均 {simulation.simExpectedRunoutTricks.toFixed(2)}周
                {!analysis.isTrumpSuit && contractSuit !== 'NT' && (
                  <> · ラッフ後 {runout.effectiveRunoutWins.toFixed(2)}周</>
                )}
              </div>
            </div>

            <div className="p-3.5 bg-[#081a15]">
              <div className="text-[11px] text-[#9cb5a9]">1巡目からの連続勝利期待</div>
              <div className="font-mono-num tabular-nums text-2xl font-bold text-white mt-1">
                {runout.expectedUninterruptedWins.toFixed(2)}
                <span className="text-sm text-[#9cb5a9] font-normal"> 周</span>
              </div>
              <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1">
                全周完走率 {formatPct(simulation.simFullRunoutProb)} · 長さ勝ち {runout.expectedLengthWinners.toFixed(2)}周
              </div>
            </div>

            <div className="p-3.5 bg-[#081a15]">
              <div className="text-[11px] text-[#9cb5a9]">
                {establishment.missingThreats.length > 0 && establishment.targetCard
                  ? `上位札落下→${establishment.targetCard.id}昇格率`
                  : '上位ストッパー状態'}
              </div>
              <div className="font-mono-num tabular-nums text-2xl font-bold text-[#f4d78e] mt-1">
                {establishment.missingThreats.length > 0
                  ? formatPct(establishment.exactDropProb)
                  : runout.topMissingStoppers === 0
                    ? '100.0%'
                    : `${runout.topMissingStoppers}枚上位未出`}
              </div>
              <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1">
                {establishment.missingThreats.length > 0
                  ? `対象 ${establishment.missingThreats.map(c => c.id).join('・')} · シミュ ${formatPct(simulation.simAllThreatsDropProb)}`
                  : `相手全員枯渇率 ${formatPct(runout.exhaustAllOppsProb)}`}
              </div>
            </div>

            <div className="p-3.5 bg-[#081a15]">
              <div className="text-[11px] text-[#9cb5a9]">セイム2被弾 / 敵枯渇</div>
              <div
                className={`font-mono-num tabular-nums text-2xl font-bold mt-1 ${
                  runout.round1SameTwoRisk >= 0.25 ? 'text-[#fca5a5]' : 'text-white'
                }`}
              >
                {trickNo === 0 ? '0.0%' : formatPct(runout.round1SameTwoRisk)}
                <span className="text-xs text-[#9cb5a9] font-normal ml-1">
                  {trickNo === 0 ? '(1T無効)' : '(1巡目)'}
                </span>
              </div>
              <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1">
                2巡目2残存 {formatPct(runout.round2SameTwoRisk)} · 敵ボイド {formatPct(distribution.anyEnemyVoidProb)}
              </div>
            </div>
          </div>

          {/* Win-Threshold Summary Strip */}
          <div
            data-testid="combo-win-thresholds"
            className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3"
          >
            {[
              {
                label: '1勝以上の達成率',
                prob: winStats.atLeastOneProb,
                barColor: 'bg-[#83e3b4]',
                textColor: 'text-[#83e3b4]',
              },
              {
                label: `${winStats.halfTargetWins}勝以上（半数超え）`,
                prob: winStats.atLeastHalfProb,
                barColor: 'bg-[#e1bc70]',
                textColor: 'text-[#f4d78e]',
              },
              {
                label: `全${runout.myLength}勝完走率`,
                prob: winStats.fullSweepProb,
                barColor: 'bg-[#93c5fd]',
                textColor: 'text-white',
              },
            ].map(item => (
              <div
                key={item.label}
                className="p-3 rounded-lg bg-[#081a15] border border-white/10"
              >
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="text-[#cbd8d1] font-semibold">{item.label}</span>
                  <span className={`font-mono-num tabular-nums font-bold ${item.textColor}`}>
                    {formatPct(item.prob)}
                  </span>
                </div>
                <div className="relative h-2 w-full rounded-full bg-white/10 overflow-hidden mt-2">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${item.barColor}`}
                    style={{ width: `${Math.min(100, Math.max(0, item.prob * 100))}%` }}
                  />
                  <span className="absolute top-0 bottom-0 left-1/2 w-px bg-white/30" aria-hidden="true" />
                </div>
                <div className="text-[11px] font-mono-num text-[#9cb5a9] mt-1">
                  {formatApproxOdds(item.prob)}（4,000回試行）
                </div>
              </div>
            ))}
          </div>

          {/* Threat Drop vs Round-2 Same-2 Comparison */}
          {establishment.missingThreats.length > 0 && establishment.targetCard && (
            <div className="mt-3 p-3.5 rounded-lg bg-[#081a15] border border-[#e1bc70]/25 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[#83e3b4]">
                    {establishment.targetCard.id} 昇格ドロップ率（{establishment.missingThreats.map(c => c.id).join('・')}落下）
                  </span>
                  <span className="font-mono-num tabular-nums font-bold text-[#f4d78e]">
                    {formatPct(establishment.exactDropProb)}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#83e3b4]"
                    style={{ width: `${Math.min(100, Math.max(0, establishment.exactDropProb * 100))}%` }}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-semibold text-[#fca5a5]">
                    2巡目セイム2残存被弾リスク
                  </span>
                  <span className="font-mono-num tabular-nums font-bold text-[#fca5a5]">
                    {formatPct(runout.round2SameTwoRisk)}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#f87171]"
                    style={{ width: `${Math.min(100, Math.max(0, runout.round2SameTwoRisk * 100))}%` }}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Concise Analytical Summary */}
          <div className="mt-3 px-3.5 py-2.5 rounded-lg bg-[#081a15] border border-white/10 text-xs text-[#d6e3dc] leading-relaxed">
            <span className="font-bold text-[#f4d78e] mr-2">分析所見</span>
            {establishment.missingThreats.length > 0 && establishment.cashRounds > 0
              ? `${establishment.summaryJa} `
              : ''}
            {runout.summaryJa}
          </div>

          {/* Interactive Recharts Visualizations: Win-Rate Progression, Cumulative Trick EV & Distribution */}
          <ComboChartsSection analysis={analysis} />

          {/* 2-Column Detailed Analytical Tables */}
          <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Left: Round-by-Round Opponent Card Drop Simulation */}
            <div>
              <div className="flex items-baseline justify-between gap-2 mb-2.5">
                <h3 className="text-sm font-bold text-white">
                  巡目ごとの相手カード落ちシミュレーション
                </h3>
                <span className="font-mono-num text-[11px] text-[#9cb5a9]">
                  {simulation.trials.toLocaleString()}回試行（超幾何配分）
                </span>
              </div>

              <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#081a15]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9]">
                      <th className="py-2 px-2.5 font-semibold">巡目 / 出し札</th>
                      <th className="py-2 px-2 font-semibold text-right">勝率</th>
                      <th className="py-2 px-2 font-semibold text-right">脅威全落下</th>
                      <th className="py-2 px-2 font-semibold text-right">相手残札</th>
                      <th className="py-2 px-2.5 font-semibold text-right">枯渇人数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 font-mono-num tabular-nums">
                    {simulation.roundByRound.map(row => {
                      const pct = Math.round(row.winProb * 100);
                      return (
                        <tr key={row.round} className="hover:bg-white/[0.03]">
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span className="text-[#9cb5a9] mr-1.5">{row.round}巡</span>
                            <span className={`font-bold ${suitColorOnDark(row.cardId[0] as Suit)}`}>
                              {row.cardId}
                            </span>
                            {row.sameTwoHitProb >= 0.05 && (
                              <span className="ml-1.5 text-[10px] text-[#fca5a5]">
                                2被弾{Math.round(row.sameTwoHitProb * 100)}%
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-2 text-right">
                            <div className="inline-flex items-center justify-end gap-2">
                              <div className="w-12 h-1.5 rounded-full bg-white/10 overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    pct >= 75 ? 'bg-[#83e3b4]' : pct >= 40 ? 'bg-[#e1bc70]' : 'bg-[#f87171]'
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className={pct >= 75 ? 'text-[#83e3b4] font-semibold' : 'text-[#d6e3dc]'}>
                                {formatPct(row.winProb)}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-2 text-right text-[#f4d78e]">
                            {establishment.missingThreats.length > 0 ? formatPct(row.threatsClearedProb) : '—'}
                          </td>
                          <td className="py-2 px-2 text-right text-[#cbd8d1]">
                            {row.avgRemainingOppCards.toFixed(1)}枚
                          </td>
                          <td className="py-2 px-2.5 text-right text-[#9cb5a9]">
                            {row.avgOppsVoid.toFixed(1)}人
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Exact Top Opponent Split Shapes */}
              {runout.topSplits.length > 0 && (
                <div className="mt-2.5 text-[11px] text-[#9cb5a9] font-mono-num tabular-nums flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="text-[#cbd8d1] font-sans font-semibold">主な相手配分コンボ:</span>
                  {runout.topSplits.map((sp, i) => (
                    <span key={sp.shape}>
                      {i > 0 && <span aria-hidden="true" className="text-white/25 mr-2.5">·</span>}
                      <span className="text-white">{sp.shape}</span> ({formatPct(sp.prob)})
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Right: Optimal Lead-Order EV Comparison */}
            <div>
              {leadOrder.options.length > 0 && (
                <div>
                  <div className="flex items-baseline justify-between gap-2 mb-2">
                    <h3 className="text-sm font-bold text-white">切り順別・総合期待値（EV）</h3>
                    <span className="font-mono-num text-[11px] text-[#9cb5a9]">
                      外エントリー {outsideEntries}回前提
                    </span>
                  </div>
                  <p className="text-xs text-[#b8cbc0] mb-2 leading-relaxed">{leadOrder.verdictJa}</p>
                  {/* Visual EV Comparison Bars */}
                  <div
                    data-testid="combo-lead-order-bars"
                    className="mb-3 p-3 rounded-lg border border-white/10 bg-[#081a15] space-y-2"
                  >
                    {leadOrder.options.map(opt => {
                      const isBest = opt.strategy === leadOrder.recommended.strategy;
                      const barPct = normalizeEvBarPercent(opt.compositeEV, leadEvBounds.min, leadEvBounds.max);
                      return (
                        <div key={opt.strategy} className="text-xs">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className={isBest ? 'font-bold text-[#83e3b4]' : 'text-[#cbd8d1]'}>
                              {opt.labelJa}
                              {isBest && <span className="ml-1.5 text-[10px] text-[#f4d78e]">最適</span>}
                            </span>
                            <span className={`font-mono-num tabular-nums font-bold ${isBest ? 'text-[#f4d78e]' : 'text-[#d6e3dc]'}`}>
                              EV {opt.compositeEV >= 0 ? '+' : ''}{opt.compositeEV.toFixed(2)}
                            </span>
                          </div>
                          <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-200 ${
                                isBest ? 'bg-[#e1bc70]' : 'bg-[#2a6b54]'
                              }`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#081a15]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9]">
                          <th className="py-2 px-2.5 font-semibold">切り順戦略</th>
                          <th className="py-2 px-2 font-semibold">手順例</th>
                          <th className="py-2 px-2 font-semibold text-right">期待勝利</th>
                          <th className="py-2 px-2 font-semibold text-right">絵札収支</th>
                          <th className="py-2 px-2.5 font-semibold text-right">総合EV</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5 font-mono-num tabular-nums">
                        {leadOrder.options.map(opt => {
                          const isBest = opt.strategy === leadOrder.recommended.strategy;
                          return (
                            <tr
                              key={opt.strategy}
                              className={isBest ? 'bg-[#12362a]/75' : 'hover:bg-white/[0.03]'}
                            >
                              <td className="py-2 px-2.5 font-sans whitespace-nowrap">
                                <span className={isBest ? 'font-bold text-[#83e3b4]' : 'text-[#d6e3dc]'}>
                                  {opt.labelJa}
                                </span>
                                {isBest && (
                                  <span className="ml-1.5 text-[10px] font-bold text-[#f4d78e]">最適</span>
                                )}
                              </td>
                              <td className="py-2 px-2 whitespace-nowrap text-[#cbd8d1]">
                                {opt.sequencePreview}
                              </td>
                              <td className="py-2 px-2 text-right text-[#d6e3dc]">
                                {opt.expectedWins.toFixed(2)}周
                              </td>
                              <td
                                className={`py-2 px-2 text-right ${
                                  opt.expectedFaceNet >= 0 ? 'text-[#83e3b4]' : 'text-[#fca5a5]'
                                }`}
                              >
                                {opt.expectedFaceNet >= 0 ? '+' : ''}
                                {opt.expectedFaceNet.toFixed(2)}点
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right font-bold ${
                                  isBest ? 'text-[#f4d78e]' : 'text-[#cbd8d1]'
                                }`}
                              >
                                {opt.compositeEV >= 0 ? '+' : ''}
                                {opt.compositeEV.toFixed(2)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
