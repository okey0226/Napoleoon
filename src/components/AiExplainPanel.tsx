import { useMemo, useState } from 'react';
import { BarChart3, BookOpen, RotateCcw, ShieldAlert, Sparkles } from 'lucide-react';
import { SUITS, type Card, type Suit } from '../game/constants.ts';
import {
  EXPLAIN_LEAD_PRESETS,
  buildInteractiveScenario,
  explainAiLeadDecision,
  type ExplainLeadScenario,
} from '../game/ai-explainer.ts';
import {
  computeCandidateStageCounts,
  formatApproxOdds,
  normalizeEvBarPercent,
} from '../utils/strategyLabVisuals.ts';
import { LabSummaryHeader } from './LabSummaryHeader.tsx';

const RED_SUITS = new Set<Suit>(['♥', '♦']);
const TRICK_OPTIONS = [
  { value: 0, label: '1T目（セイム2無効）' },
  { value: 1, label: '2T目（セイム2有効）' },
  { value: 3, label: '4T目' },
  { value: 5, label: '6T目' },
];

function suitColorClass(suit: Suit): string {
  return RED_SUITS.has(suit) ? 'text-[#dc2626]' : 'text-[#0f172a]';
}

function suitTextOnDark(suit: Suit): string {
  return RED_SUITS.has(suit) ? 'text-[#f87171]' : 'text-[#e2ece7]';
}

function PlayingCardButton({
  card,
  isChosen,
  isBlocked,
  isSelected,
  onClick,
}: {
  card: Card;
  isChosen: boolean;
  isBlocked: boolean;
  isSelected: boolean;
  onClick: () => void;
}) {
  const statusText = isChosen ? '推奨' : isBlocked ? '除外' : '';
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isSelected}
      aria-label={`${card.id}${isChosen ? '（AI推奨リード）' : isBlocked ? '（ガード除外）' : ''}の判断理由を見る`}
      className={`group relative flex flex-col items-center justify-between w-[54px] h-[76px] rounded-lg px-1.5 py-1.5 transition-transform duration-150 cursor-pointer shrink-0 select-none ${
        isChosen
          ? 'bg-white ring-2 ring-[#e1bc70] shadow-[0_6px_18px_rgba(225,188,112,0.28)] -translate-y-1'
          : isSelected
            ? 'bg-white ring-2 ring-[#83e3b4] -translate-y-0.5'
            : isBlocked
              ? 'bg-[#e8ecea]/65 opacity-65 hover:opacity-90'
              : 'bg-[#f8faf9] hover:-translate-y-0.5'
      }`}
    >
      <span className={`self-start font-mono-num text-[11px] font-extrabold leading-none ${suitColorClass(card.suit)}`}>
        {card.rank}
      </span>
      <span className={`text-xl leading-none ${suitColorClass(card.suit)}`} aria-hidden="true">
        {card.suit}
      </span>
      <span
        className={`text-[10px] font-bold leading-none whitespace-nowrap ${
          isChosen ? 'text-[#9a6b12]' : isBlocked ? 'text-[#b91c1c]' : 'text-transparent'
        }`}
      >
        {statusText || '・'}
      </span>
    </button>
  );
}

export function AiExplainPanel() {
  const [presetId, setPresetId] = useState<string>(EXPLAIN_LEAD_PRESETS[0].id);
  const [trickNoOverride, setTrickNoOverride] = useState<number | null>(null);
  const [napVoidOverride, setNapVoidOverride] = useState<Suit[] | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);

  const basePreset: ExplainLeadScenario = useMemo(
    () => EXPLAIN_LEAD_PRESETS.find(p => p.id === presetId) ?? EXPLAIN_LEAD_PRESETS[0],
    [presetId],
  );

  const activeScenario = useMemo(() => {
    return buildInteractiveScenario(basePreset, {
      trickNo: trickNoOverride ?? undefined,
      napVoidSuits: napVoidOverride ?? undefined,
    });
  }, [basePreset, trickNoOverride, napVoidOverride]);

  const explanation = useMemo(() => explainAiLeadDecision(activeScenario), [activeScenario]);

  const activeTrickNo = activeScenario.trickNo;
  const activeNapVoids = explanation.meta.napVoidSuits;
  const isAllianceView = activeScenario.seat !== activeScenario.contract.nap;
  const hasCustomOverrides = trickNoOverride !== null || napVoidOverride !== null;

  const handleSelectPreset = (nextId: string) => {
    setPresetId(nextId);
    setTrickNoOverride(null);
    setNapVoidOverride(null);
    setSelectedCardId(null);
  };

  const handleToggleNapVoid = (suit: Suit) => {
    if (suit === activeScenario.contract.suit) return;
    const current = new Set(activeNapVoids);
    if (current.has(suit)) current.delete(suit);
    else current.add(suit);
    setNapVoidOverride(Array.from(current));
  };

  const handleReset = () => {
    setTrickNoOverride(null);
    setNapVoidOverride(null);
    setSelectedCardId(null);
  };

  const highlightedCardId = selectedCardId ?? explanation.chosenCard.id;

  const stageCounts = useMemo(
    () => computeCandidateStageCounts(explanation.candidates),
    [explanation.candidates],
  );
  const blockedCandidates = useMemo(
    () => explanation.candidates.filter(c => c.blocked),
    [explanation.candidates],
  );
  const leadEvBounds = useMemo(() => {
    const opts = explanation.combinatorics.leadOrderAnalysis?.options ?? [];
    if (opts.length === 0) return { min: 0, max: 1 };
    const vals = opts.map(o => o.compositeEV);
    return { min: Math.min(...vals), max: Math.max(...vals) };
  }, [explanation.combinatorics.leadOrderAnalysis]);

  return (
    <section
      aria-labelledby="ai-explain-heading"
      className="mb-6 p-5 sm:p-6 rounded-xl border border-[#e1bc70]/35 bg-[#0b231c]"
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-white/10">
        <div>
          <h2 id="ai-explain-heading" className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-[#e1bc70] shrink-0" />
            AI判断解説（リード理由の可視化）
          </h2>
          <p className="text-xs text-[#9cb5a9] mt-1">
            実戦思考エンジン連動 <span aria-hidden="true">·</span> なぜそのスート（弱スート / 強A / 切り札）をリードしたかを即時解説
          </p>
        </div>
        {hasCustomOverrides && (
          <button
            type="button"
            onClick={handleReset}
            className="min-h-[40px] self-start sm:self-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#081a15] hover:border-[#e1bc70]/45 text-xs font-semibold text-[#d6e3dc] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            初期局面に戻す
          </button>
        )}
      </div>

      {/* 3-Part Visual Summary Header */}
      <LabSummaryHeader
        testIdPrefix="explain-summary"
        whatLabel="実戦リード判断パイプライン"
        whatText="手札全体からセイム2自爆・ルール制限の候補を除外した上で、スート別の回し切り期待勝利数・未出役札・敵ボイド率を比較して最終リードを決定する過程を可視化します。"
        resultHeadline={`推奨リード: ${explanation.chosenCard.id}（${explanation.categoryLabel}）`}
        resultTone={
          !explanation.meta.sameTwoActive || explanation.combinatorics.chosenSuitSameTwoProb >= 0.7
            ? 'good'
            : 'gold'
        }
        resultDetail={`手札${stageCounts.total}枚中 ${stageCounts.blocked}枚をガード除外 · 1巡目セイム2 ${
          explanation.meta.sameTwoActive
            ? `${(explanation.combinatorics.chosenSuitSameTwoProb * 100).toFixed(1)}%`
            : '1T無効'
        } · 敵ボイド ${(explanation.combinatorics.chosenSuitAnyEnemyVoidProb * 100).toFixed(1)}%`}
        premiseItems={[
          { label: '立場 / 切り札', value: `${explanation.meta.roleLabel} · ${explanation.meta.trumpLabel}` },
          {
            label: 'トリック / セイム2',
            value: `第${explanation.meta.trickNumberDisplay}T · ${explanation.meta.sameTwoActive ? '有効' : '無効'}`,
          },
          {
            label: '未出切り札 / 自手',
            value:
              activeScenario.contract.suit === 'NT'
                ? 'NT（切札なし）'
                : `${explanation.meta.unseenTrumps}枚 / 自${explanation.meta.myTrumps}枚`,
          },
          {
            label: 'ナポボイド仮定',
            value: activeNapVoids.length > 0 ? activeNapVoids.join('・') : 'なし',
          },
        ]}
      />

      {/* Scenario Selector Tabs */}
      <div className="mt-4">
        <div className="text-xs font-semibold text-[#9cb5a9] mb-2">検証シナリオを選択</div>
        <div
          role="group"
          aria-label="検証シナリオ"
          className="flex flex-wrap gap-1.5 p-1 rounded-lg bg-[#071813] border border-white/10"
        >
          {EXPLAIN_LEAD_PRESETS.map(preset => {
            const active = preset.id === presetId;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectPreset(preset.id)}
                className={`min-h-[40px] px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#e1bc70] text-[#0c2019] font-bold shadow-sm'
                    : 'text-[#c4d5cc] hover:text-white hover:bg-white/5'
                }`}
              >
                {preset.shortLabel}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-[#b7cabf] mt-2.5 leading-relaxed">{basePreset.subtitle}</p>
      </div>

      {/* Interactive What-If Controls */}
      <div className="mt-4 pt-4 border-t border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Trick Number Selector (Same-2 Boundary Toggle) */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-[#9cb5a9] whitespace-nowrap">トリック進行:</span>
          <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-[#071813] border border-white/10">
            {TRICK_OPTIONS.map(opt => {
              const active = activeTrickNo === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setTrickNoOverride(opt.value);
                    setSelectedCardId(null);
                  }}
                  className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#1a4738] text-[#fbf6ea] border border-[#83e3b4]/45'
                      : 'text-[#9eb5aa] hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Napoleon Void Toggle (for Alliance scenarios) */}
        {isAllianceView && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[#9cb5a9] whitespace-nowrap">ナポレオンのボイド仮定:</span>
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10">
              {SUITS.map(suit => {
                const disabled = suit === activeScenario.contract.suit;
                const active = activeNapVoids.includes(suit);
                return (
                  <button
                    key={suit}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    aria-label={`ナポレオンの${suit}ボイドを${active ? '解除' : '設定'}`}
                    onClick={() => handleToggleNapVoid(suit)}
                    className={`min-h-[36px] min-w-[40px] px-2.5 py-1 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      active
                        ? 'bg-[#e1bc70]/25 text-[#f4d78e] border border-[#e1bc70]/60'
                        : 'text-[#9eb5aa] hover:text-white hover:bg-white/5'
                    }`}
                  >
                    <span className={active ? '' : suitTextOnDark(suit)}>{suit}</span>
                    {active ? ' 枯' : ''}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Situation Metadata Strip (Zero-pill clean inline typography) */}
      <div className="mt-4 px-3.5 py-2.5 rounded-lg bg-[#081a15] border border-white/10 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#cbd8d1] font-mono-num">
        <span className="font-bold text-white">{explanation.meta.roleLabel}</span>
        <span aria-hidden="true" className="text-white/30">·</span>
        <span className="text-[#f4d78e] font-semibold">{explanation.meta.trumpLabel}</span>
        <span aria-hidden="true" className="text-white/30">·</span>
        <span>第{explanation.meta.trickNumberDisplay}トリック</span>
        <span aria-hidden="true" className="text-white/30">·</span>
        <span className={explanation.meta.sameTwoActive ? 'text-[#fca5a5]' : 'text-[#83e3b4]'}>
          セイム2: {explanation.meta.sameTwoActive ? '有効' : '無効（1T目）'}
        </span>
        {activeScenario.contract.suit !== 'NT' && (
          <>
            <span aria-hidden="true" className="text-white/30">·</span>
            <span>
              残り未出切り札 <strong className="text-white">{explanation.meta.unseenTrumps}枚</strong>（自手 {explanation.meta.myTrumps}枚）
            </span>
          </>
        )}
      </div>

      {/* Hand Strip */}
      <div className="mt-4">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <span className="text-xs font-semibold text-[#9cb5a9]">手札（カードをクリックして各候補の解説を確認）</span>
          <span className="text-xs text-[#9cb5a9] font-mono-num">
            {activeScenario.hand.length}枚
          </span>
        </div>
        <div className="flex flex-wrap gap-2 py-1">
          {activeScenario.hand.map(card => {
            const cand = explanation.candidates.find(c => c.card.id === card.id);
            return (
              <PlayingCardButton
                key={card.id}
                card={card}
                isChosen={card.id === explanation.chosenCard.id}
                isBlocked={Boolean(cand?.blocked)}
                isSelected={highlightedCardId === card.id}
                onClick={() => setSelectedCardId(card.id)}
              />
            );
          })}
        </div>
      </div>

      {/* 4-Stage Reasoning Pipeline Visual */}
      <div
        data-testid="ai-reasoning-pipeline"
        className="mt-5 p-4 rounded-xl bg-[#071813] border border-[#83e3b4]/30"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <h3 className="text-xs font-bold text-[#83e3b4]">
            AI思考パイプライン（入力 → ガード除外 → スート実測比較 → 最終判断）
          </h3>
          <span className="font-mono-num text-[11px] text-[#9cb5a9]">
            総手札 {stageCounts.total}枚 → ガード通過 {stageCounts.total - stageCounts.blocked}枚 → 最終決定 {explanation.chosenCard.id}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          {/* Stage 1: Input */}
          <div className="md:col-span-3 p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="text-[11px] font-bold text-[#9cb5a9]">Stage 1 · 入力条件</div>
            <div className="font-mono-num text-white font-bold mt-1">
              手札 {stageCounts.total}枚 / 第{explanation.meta.trickNumberDisplay}T
            </div>
            <div className="text-[11px] text-[#b8cbc0] mt-1 leading-relaxed">
              {explanation.meta.roleLabel} · {explanation.meta.trumpLabel}
              {activeNapVoids.length > 0 ? ` · ナポ枯 ${activeNapVoids.join('')}` : ''}
            </div>
          </div>

          {/* Stage 2: Guard Exclusion */}
          <div className="md:col-span-3 p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="text-[11px] font-bold text-[#fca5a5]">Stage 2 · ガード除外</div>
            <div className="font-mono-num font-bold text-white mt-1">
              除外 {stageCounts.blocked}枚 / 通過 {stageCounts.total - stageCounts.blocked}枚
            </div>
            <div className="text-[11px] text-[#b8cbc0] mt-1 leading-relaxed">
              {blockedCandidates.length > 0
                ? `除外札: ${blockedCandidates.map(c => c.card.id).join('・')}`
                : 'ルール/自爆ガード該当なし'}
            </div>
          </div>

          {/* Stage 3: Suit Runout & Lead-Order Metric Comparison */}
          <div className="md:col-span-4 p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <span className="text-[11px] font-bold text-[#f4d78e]">
                Stage 3 · スート別回し切り期待勝数
              </span>
              <span className="text-[10px] text-[#8da79a]">実測コンボ値</span>
            </div>
            <div className="space-y-1.5">
              {explanation.combinatorics.suitRunouts.map(sr => {
                const isChosen = sr.suit === explanation.chosenCard.suit;
                const val =
                  activeScenario.contract.suit === 'NT'
                    ? sr.expectedTotalRunoutWins
                    : sr.effectiveRunoutWins;
                const widthPct = Math.min(100, Math.max(6, (val / Math.max(1, sr.myLength)) * 100));
                return (
                  <div key={sr.suit} className="text-[11px] font-mono-num tabular-nums">
                    <div className="flex items-center justify-between gap-2">
                      <span className={isChosen ? 'font-bold text-[#83e3b4]' : 'text-[#cbd8d1]'}>
                        {sr.suit} ({sr.myLength}枚)
                        {isChosen ? ' ← 選択' : ''}
                      </span>
                      <span className={isChosen ? 'font-bold text-[#f4d78e]' : 'text-[#cbd8d1]'}>
                        {val.toFixed(2)} / {sr.myLength}周
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden mt-0.5">
                      <div
                        className={`h-full rounded-full ${isChosen ? 'bg-[#83e3b4]' : 'bg-[#2a6b54]'}`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Stage 4: Final Decision */}
          <div className="md:col-span-2 p-3 rounded-lg bg-[#0f2b21] border border-[#e1bc70]/45 flex flex-col justify-between">
            <div className="text-[11px] font-bold text-[#e1bc70]">Stage 4 · 最終判断</div>
            <div className="font-mono-num text-xl font-extrabold text-white my-1">
              {explanation.chosenCard.id}
            </div>
            <div className="text-[11px] text-[#83e3b4] font-semibold">
              {explanation.categoryLabel}
            </div>
          </div>
        </div>
      </div>

      {/* Primary Decision Verdict */}
      <div className="mt-5 p-4 sm:p-5 rounded-xl bg-[#081a15] border border-[#e1bc70]/30">
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-14 h-[74px] rounded-lg bg-white ring-2 ring-[#e1bc70] flex flex-col items-center justify-between py-1.5 px-1.5 shadow-md">
              <span className={`self-start font-mono-num text-xs font-extrabold leading-none ${suitColorClass(explanation.chosenCard.suit)}`}>
                {explanation.chosenCard.rank}
              </span>
              <span className={`text-2xl leading-none ${suitColorClass(explanation.chosenCard.suit)}`} aria-hidden="true">
                {explanation.chosenCard.suit}
              </span>
              <span className="text-[10px] font-bold text-[#9a6b12] leading-none">推奨</span>
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-[#e1bc70] mb-1">
              AI判断カテゴリ <span aria-hidden="true">·</span> {explanation.categoryLabel}
            </div>
            <h3 className="text-sm sm:text-base font-bold text-white leading-snug">
              {explanation.headline}
            </h3>
            <p className="text-xs sm:text-[13px] text-[#cfe0d7] mt-2 leading-relaxed">
              {explanation.suitRationale}
            </p>
          </div>
        </div>
      </div>

      {/* Two-Column Dedicated Feedback: Weak Suit vs Strong Ace */}
      <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="p-4 rounded-xl bg-[#081a15] border border-white/10">
          <h3 className="text-xs font-bold text-[#83e3b4] mb-2 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            弱いスート・数札の判断フィードバック
          </h3>
          <p className="text-xs text-[#d6e3dc] leading-relaxed">
            {explanation.weakSuitFeedback}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-[#081a15] border border-white/10">
          <h3 className="text-xs font-bold text-[#f4d78e] mb-2 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            強いAの切り出し・温存フィードバック
          </h3>
          <p className="text-xs text-[#d6e3dc] leading-relaxed">
            {explanation.strongAceFeedback}
          </p>
        </div>
      </div>

      {/* Exact Combinatorics & Suit-Establishment Analysis */}
      <div className="mt-4 p-4 rounded-xl bg-[#081a15] border border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/10">
          <h3 className="text-xs font-bold text-[#e1bc70] flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 shrink-0" />
            コンボ確率・スート確立分析（超幾何厳密計算）
          </h3>
          <span className="text-[11px] font-mono-num text-[#9cb5a9]">
            推奨スート {explanation.chosenCard.suit}（未出 {explanation.combinatorics.chosenSuitUnseenCount}枚）
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          {(() => {
            const p1 = explanation.meta.sameTwoActive
              ? explanation.combinatorics.chosenSuitSameTwoProb
              : 0;
            const p2 = explanation.combinatorics.chosenSuitSecondRoundSameTwoProb;
            const pVoid = explanation.combinatorics.chosenSuitAnyEnemyVoidProb;
            const pRuff =
              activeScenario.contract.suit === 'NT'
                ? 0
                : explanation.combinatorics.chosenSuitRuffRiskProb;
            const cards = [
              {
                label: '1巡目セイム2成立率',
                valueText: explanation.meta.sameTwoActive
                  ? `${(p1 * 100).toFixed(1)}%`
                  : '0.0%（1T無効）',
                prob: p1,
                hint: explanation.meta.sameTwoActive ? formatApproxOdds(p1) : '1T目は発動しない',
                barColor: p1 >= 0.7 ? 'bg-[#83e3b4]' : p1 >= 0.45 ? 'bg-[#e1bc70]' : 'bg-[#f87171]',
              },
              {
                label: '2巡目セイム2残存率',
                valueText: `${(p2 * 100).toFixed(1)}%`,
                prob: p2,
                hint: formatApproxOdds(p2),
                barColor: p2 >= 0.3 ? 'bg-[#f87171]' : 'bg-[#e1bc70]',
              },
              {
                label: '敵ボイド発生率',
                valueText: `${(pVoid * 100).toFixed(1)}%`,
                prob: pVoid,
                hint: formatApproxOdds(pVoid),
                barColor: pVoid >= 0.5 ? 'bg-[#f87171]' : 'bg-[#e1bc70]',
              },
              {
                label: activeScenario.contract.suit === 'NT' ? '切り札ラッフ危険' : '敵ラッフ被弾率',
                valueText:
                  activeScenario.contract.suit === 'NT'
                    ? '0.0%（NT）'
                    : `${(pRuff * 100).toFixed(1)}%`,
                prob: pRuff,
                hint: activeScenario.contract.suit === 'NT' ? '切り札なし' : formatApproxOdds(pRuff),
                barColor: pRuff >= 0.35 ? 'bg-[#f87171]' : 'bg-[#83e3b4]',
              },
            ];
            return cards.map(c => (
              <div key={c.label} className="p-2.5 rounded-lg bg-[#071813] border border-white/5">
                <div className="text-[11px] text-[#9cb5a9]">{c.label}</div>
                <div className="mt-0.5 font-mono-num text-sm font-bold text-white">
                  {c.valueText}
                </div>
                <div className="relative h-1.5 w-full rounded-full bg-white/10 overflow-hidden mt-1.5">
                  <div
                    className={`h-full rounded-full ${c.barColor}`}
                    style={{ width: `${Math.min(100, Math.max(0, c.prob * 100))}%` }}
                  />
                  <span className="absolute top-0 bottom-0 left-1/2 w-px bg-white/30" aria-hidden="true" />
                </div>
                <div className="text-[10px] font-mono-num text-[#8da79a] mt-1">{c.hint}</div>
              </div>
            ));
          })()}
        </div>

        {explanation.combinatorics.suitEstablishment && explanation.combinatorics.suitEstablishment.targetCard && (
          <div className="mt-3 pt-3 border-t border-white/10">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="text-xs font-bold text-[#83e3b4]">
                ハイカード昇格ドロップ分析：{explanation.combinatorics.suitEstablishment.topCashers.map(c => c.id).join('→')} 連打で{' '}
                {explanation.combinatorics.suitEstablishment.missingThreats.map(c => c.id).join('・')} 落下 →{' '}
                {explanation.combinatorics.suitEstablishment.targetCard.id} 昇格
              </div>
              <div className="font-mono-num text-sm font-extrabold text-[#f4d78e]">
                厳密ドロップ率 {(explanation.combinatorics.suitEstablishment.exactDropProb * 100).toFixed(1)}%
              </div>
            </div>
            <p className="text-xs text-[#cfe0d7] mt-1.5 leading-relaxed">
              {explanation.combinatorics.suitEstablishment.summaryJa}
            </p>
            {explanation.combinatorics.suitEstablishment.topSplits.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono-num text-[#9cb5a9]">
                <span className="font-sans font-semibold text-[#b5c7bd]">主な相手配分コンボ:</span>
                {explanation.combinatorics.suitEstablishment.topSplits.map((sp, i) => (
                  <span key={sp.shape}>
                    {i > 0 && <span aria-hidden="true" className="mr-3 text-white/25">·</span>}
                    <span className={sp.dropsAllThreats ? 'text-[#83e3b4] font-semibold' : 'text-[#cbd8d1]'}>
                      {sp.shape} ({(sp.prob * 100).toFixed(1)}%)
                    </span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {explanation.combinatorics.suitRunouts.length > 0 && (
          <div className="mt-3 pt-3 border-t border-white/10">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
              <span className="text-xs font-bold text-[#cbd8d1]">
                スート別・回し切り期待勝利周数（長さ・札構成コンボ分析）
              </span>
              <span className="text-[11px] text-[#9cb5a9]">
                {activeScenario.contract.suit === 'NT' ? 'NT：ラッフなし全周評価' : '色立ち：切札ラッフ考慮実効値あり'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs font-mono-num">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9] font-sans">
                    <th className="py-1.5 pr-3 font-semibold">スート</th>
                    <th className="py-1.5 pr-3 font-semibold">自手 / 未出</th>
                    <th className="py-1.5 pr-3 font-semibold">連取期待</th>
                    <th className="py-1.5 pr-3 font-semibold">回し切り期待</th>
                    {activeScenario.contract.suit !== 'NT' && (
                      <th className="py-1.5 pr-3 font-semibold">ラッフ後実効</th>
                    )}
                    <th className="py-1.5 font-semibold">敵枯渇率</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {explanation.combinatorics.suitRunouts.map(sr => {
                    const isTrumpSuit = activeScenario.contract.suit === sr.suit;
                    const isChosenSuit = explanation.chosenCard.suit === sr.suit;
                    return (
                      <tr key={sr.suit} className={isChosenSuit ? 'bg-[#12362a]/70' : ''}>
                        <td className="py-1.5 pr-3 font-bold whitespace-nowrap">
                          <span className={suitTextOnDark(sr.suit)}>{sr.suit}</span>
                          {isTrumpSuit && (
                            <span className="ml-1 font-sans text-[10px] font-semibold text-[#e1bc70]">切札</span>
                          )}
                        </td>
                        <td className="py-1.5 pr-3 text-[#cbd8d1] whitespace-nowrap">
                          {sr.myLength}枚 / {sr.unseenCount}枚
                        </td>
                        <td className="py-1.5 pr-3 text-[#d6e3dc] whitespace-nowrap">
                          {sr.expectedUninterruptedWins.toFixed(2)}周
                        </td>
                        <td className="py-1.5 pr-3 font-bold text-[#83e3b4] whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <div className="w-12 h-1.5 rounded-full bg-white/10 overflow-hidden hidden sm:block">
                              <div
                                className="h-full rounded-full bg-[#83e3b4]"
                                style={{
                                  width: `${Math.min(100, Math.max(0, (sr.expectedTotalRunoutWins / Math.max(1, sr.myLength)) * 100))}%`,
                                }}
                              />
                            </div>
                            <span>{sr.expectedTotalRunoutWins.toFixed(2)}周 / {sr.myLength}</span>
                          </div>
                        </td>
                        {activeScenario.contract.suit !== 'NT' && (
                          <td className="py-1.5 pr-3 text-[#f4d78e] whitespace-nowrap">
                            {sr.effectiveRunoutWins.toFixed(2)}周
                          </td>
                        )}
                        <td className="py-1.5 text-[#cbd8d1] whitespace-nowrap">
                          {(sr.exhaustAllOppsProb * 100).toFixed(0)}%
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {explanation.combinatorics.leadOrderAnalysis && explanation.combinatorics.leadOrderAnalysis.options.length >= 2 && (
          <div className="mt-3 pt-3 border-t border-white/10">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
              <span className="text-xs font-bold text-[#f4d78e]">
                最適切り順・期待値比較（{explanation.combinatorics.leadOrderAnalysis.suit}：ハイ先出し vs ロー先出し）
              </span>
              <span className="text-[11px] font-mono-num text-[#9cb5a9]">
                外エントリー推定 {explanation.combinatorics.leadOrderAnalysis.outsideEntries.toFixed(1)}回
              </span>
            </div>
            <p className="text-xs text-[#cfe0d7] mb-2 leading-relaxed">
              {explanation.combinatorics.leadOrderAnalysis.verdictJa}
            </p>
            <div className="mb-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {explanation.combinatorics.leadOrderAnalysis.options.map((opt, idx) => {
                const isBest = idx === 0;
                const barPct = normalizeEvBarPercent(opt.compositeEV, leadEvBounds.min, leadEvBounds.max);
                return (
                  <div
                    key={opt.strategy}
                    className={`p-2 rounded-lg border text-xs ${
                      isBest ? 'border-[#e1bc70]/45 bg-[#12362a]/60' : 'border-white/10 bg-[#071813]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className={isBest ? 'font-bold text-[#83e3b4]' : 'text-[#cbd8d1]'}>
                        {opt.labelJa}
                      </span>
                      <span className={`font-mono-num font-bold ${isBest ? 'text-[#f4d78e]' : 'text-white'}`}>
                        EV {opt.compositeEV >= 0 ? '+' : ''}{opt.compositeEV.toFixed(2)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${isBest ? 'bg-[#e1bc70]' : 'bg-[#2a6b54]'}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs font-mono-num">
                <thead>
                  <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9] font-sans">
                    <th className="py-1.5 pr-3 font-semibold">切り順戦略</th>
                    <th className="py-1.5 pr-3 font-semibold">手順例</th>
                    <th className="py-1.5 pr-3 font-semibold">期待勝利</th>
                    <th className="py-1.5 pr-3 font-semibold">絵札収支</th>
                    <th className="py-1.5 pr-3 font-semibold">セイム2被弾</th>
                    <th className="py-1.5 pr-3 font-semibold">要エントリー</th>
                    <th className="py-1.5 font-semibold">総合EV</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {explanation.combinatorics.leadOrderAnalysis.options.map((opt, idx) => {
                    const isBest = idx === 0;
                    return (
                      <tr key={opt.strategy} className={isBest ? 'bg-[#12362a]/70' : ''}>
                        <td className="py-1.5 pr-3 font-sans whitespace-nowrap">
                          <span className={isBest ? 'font-bold text-[#83e3b4]' : 'text-[#d6e3dc]'}>
                            {opt.labelJa}
                          </span>
                          {isBest && (
                            <span className="ml-1.5 text-[10px] font-bold text-[#f4d78e]">最適</span>
                          )}
                        </td>
                        <td className="py-1.5 pr-3 text-[#cbd8d1] whitespace-nowrap">
                          {opt.sequencePreview}
                        </td>
                        <td className="py-1.5 pr-3 text-[#d6e3dc] whitespace-nowrap">
                          {(activeScenario.contract.suit === 'NT' ? opt.expectedWins : opt.effectiveWins).toFixed(2)}周
                        </td>
                        <td className={`py-1.5 pr-3 font-semibold whitespace-nowrap ${
                          opt.expectedFaceNet > 0.05 ? 'text-[#83e3b4]' : opt.expectedFaceNet < -0.05 ? 'text-[#fca5a5]' : 'text-[#cbd8d1]'
                        }`}>
                          {opt.expectedFaceNet >= 0 ? '+' : ''}{opt.expectedFaceNet.toFixed(2)}点
                        </td>
                        <td className={`py-1.5 pr-3 whitespace-nowrap ${
                          opt.sameTwoAmbushProb >= 0.3 ? 'text-[#fca5a5] font-bold' : 'text-[#cbd8d1]'
                        }`}>
                          {(opt.sameTwoAmbushProb * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 pr-3 text-[#cbd8d1] whitespace-nowrap">
                          {opt.reentriesNeeded.toFixed(2)}回
                        </td>
                        <td className={`py-1.5 font-bold whitespace-nowrap ${isBest ? 'text-[#f4d78e]' : 'text-[#cbd8d1]'}`}>
                          {opt.compositeEV >= 0 ? '+' : ''}{opt.compositeEV.toFixed(2)}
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

      {/* Grounded Key Board Factors */}
      <div className="mt-4 pt-4 border-t border-white/10">
        <h3 className="text-xs font-bold text-[#b5c7bd] mb-2">盤面・ルール上の根拠</h3>
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1.5 text-xs text-[#cbd8d1]">
          {explanation.keyFactors.map((factor, idx) => (
            <li key={idx} className="leading-relaxed">
              <span className="font-mono-num text-[#e1bc70] mr-1.5">{idx + 1}.</span>
              {factor}
            </li>
          ))}
        </ul>
      </div>

      {/* Per-Card Candidate Comparison Table */}
      <div className="mt-5 pt-4 border-t border-white/10">
        <h3 className="text-xs font-bold text-[#b5c7bd] mb-2.5">全手札のリード候補比較</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-[#9cb5a9]">
                <th className="py-2 pr-3 font-semibold whitespace-nowrap">札</th>
                <th className="py-2 pr-3 font-semibold whitespace-nowrap">スート区分</th>
                <th className="py-2 pr-3 font-semibold whitespace-nowrap">判定</th>
                <th className="py-2 font-semibold">AIの評価理由</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {explanation.candidates.map(cand => {
                const focused = cand.card.id === highlightedCardId;
                return (
                  <tr
                    key={cand.card.id}
                    onClick={() => setSelectedCardId(cand.card.id)}
                    className={`transition-colors cursor-pointer ${
                      focused ? 'bg-[#12362a]' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <td className="py-2.5 pr-3 font-mono-num font-bold whitespace-nowrap">
                      <span className={suitTextOnDark(cand.card.suit)}>{cand.card.id}</span>
                    </td>
                    <td className="py-2.5 pr-3 text-[#b5c7bd] whitespace-nowrap">
                      {cand.suitRole}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap font-semibold">
                      <span
                        className={
                          cand.isChosen
                            ? 'text-[#f4d78e]'
                            : cand.blocked
                              ? 'text-[#fca5a5]'
                              : cand.statusLabel === '温存'
                                ? 'text-[#83e3b4]'
                                : 'text-[#9eb5aa]'
                        }
                      >
                        {cand.statusLabel}
                      </span>
                    </td>
                    <td className="py-2.5 text-[#d6e3dc] leading-relaxed">
                      {cand.reason}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
