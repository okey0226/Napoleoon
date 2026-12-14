import { useMemo, useState } from 'react';
import { Calculator, Layers, Minus, Plus, RotateCcw, ShieldAlert } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SUITS, type BidSuit, type Suit } from '../game/constants.ts';
import {
  SAME_TWO_PRESETS,
  calculateSameTwoSituation,
  type SameTwoCalcInput,
  type SameTwoPreset,
  type SameTwoVerdictCode,
  type SeatPosition,
} from '../game/same-two-calculator.ts';
import { computeTopNCoverage, formatApproxOdds } from '../utils/strategyLabVisuals.ts';
import { LabSummaryHeader } from './LabSummaryHeader.tsx';

const RED_SUITS = new Set<Suit>(['♥', '♦']);

const CONTRACT_OPTIONS: Array<{ value: BidSuit; label: string }> = [
  { value: 'NT', label: 'NT' },
  { value: '♠', label: '切札 ♠' },
  { value: '♥', label: '切札 ♥' },
  { value: '♦', label: '切札 ♦' },
  { value: '♣', label: '切札 ♣' },
];

const SEAT_OPTIONS: Array<{ value: SeatPosition; label: string; shortLabel: string }> = [
  { value: 1, label: '1番手(リード)', shortLabel: '後続4人' },
  { value: 2, label: '2番手', shortLabel: '後続3人' },
  { value: 3, label: '3番手', shortLabel: '後続2人' },
  { value: 4, label: '4番手', shortLabel: '後続1人' },
  { value: 5, label: '5番手(ラスト)', shortLabel: '後続0人' },
];

const KITTY_OPTIONS: Array<{ value: 0 | 1 | 2; label: string }> = [
  { value: 0, label: 'ナポ(裏0未知)' },
  { value: 1, label: '裏1枚未知' },
  { value: 2, label: '連合(裏2未知)' },
];

function suitColorOnDark(suit: Suit): string {
  return RED_SUITS.has(suit) ? 'text-[#f87171]' : 'text-[#e2ece7]';
}

function formatPct(p: number): string {
  return `${(Math.min(1, Math.max(0, p)) * 100).toFixed(1)}%`;
}

function verdictBannerStyle(code: SameTwoVerdictCode): {
  container: string;
  title: string;
} {
  switch (code) {
    case 'GUARANTEED':
    case 'STRONG_GO':
      return {
        container: 'border-[#83e3b4]/45 bg-[#0f2f24]',
        title: 'text-[#83e3b4]',
      };
    case 'PLAYABLE':
      return {
        container: 'border-[#e1bc70]/45 bg-[#1d281b]',
        title: 'text-[#f4d78e]',
      };
    case 'RULE_OFF_TRICK0':
      return {
        container: 'border-white/20 bg-[#081a15]',
        title: 'text-[#e1bc70]',
      };
    case 'KILLER_WARNING':
    case 'RISKY':
    case 'AVOID':
    case 'BROKEN_OR_VOID':
      return {
        container: 'border-[#f87171]/40 bg-[#221518]',
        title: 'text-[#fca5a5]',
      };
  }
}

interface CurveTooltipPayloadItem {
  payload?: {
    label: string;
    followPct: number;
    cleanWinPct: number;
    isCurrent: boolean;
  };
}

function UnseenCurveTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: CurveTooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-lg border border-[#e1bc70]/45 bg-[#071813]/95 px-3 py-2 text-xs shadow-lg">
      <div className="font-bold text-white mb-1">
        未出 {row.label}
        {row.isCurrent ? '（現在選択）' : ''}
      </div>
      <div className="space-y-0.5 font-mono-num tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#83e3b4]">全員フォロー率</span>
          <span className="font-bold text-white">{row.followPct.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#f4d78e]">安全勝率</span>
          <span className="font-bold text-[#f4d78e]">{row.cleanWinPct.toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

interface ShapeTooltipPayloadItem {
  payload?: {
    shape: string;
    totalPct: number;
    followSurvivePct: number;
    brokenOrVoidPct: number;
    conditionalPct: number;
    kittyCards: number;
  };
}

function ShapeDistTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ShapeTooltipPayloadItem[];
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-lg border border-[#e1bc70]/45 bg-[#071813]/95 px-3 py-2 text-xs shadow-lg">
      <div className="font-bold text-white font-mono-num tabular-nums mb-1">
        組み合わせ: {row.shape}
      </div>
      <div className="space-y-0.5 font-mono-num tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#cbd8d1]">出現確率</span>
          <span className="font-bold text-white">{row.totalPct.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#83e3b4]">全員フォロー維持</span>
          <span className="font-bold text-[#83e3b4]">{row.followSurvivePct.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#fca5a5]">後続枯れ/不成立</span>
          <span className="font-bold text-[#fca5a5]">{row.brokenOrVoidPct.toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4 pt-0.5 border-t border-white/10">
          <span className="text-[#9cb5a9]">裏札に入り込む枚数</span>
          <span className="font-bold text-[#f4d78e]">{row.kittyCards}枚</span>
        </div>
      </div>
    </div>
  );
}

export function SameTwoCalcPanel() {
  const initialPreset = SAME_TWO_PRESETS[0];

  const [activePresetId, setActivePresetId] = useState<string | null>(initialPreset.id);
  const [input, setInput] = useState<SameTwoCalcInput>(initialPreset.input);
  const [mySuitLength, setMySuitLength] = useState<number>(initialPreset.mySuitLength);
  const [playedInSuit, setPlayedInSuit] = useState<number>(initialPreset.playedInSuit);
  const [showAllShapes, setShowAllShapes] = useState<boolean>(false);

  const result = useMemo(() => calculateSameTwoSituation(input), [input]);

  const maxUnseenAllowed = Math.min(12, Math.max(0, result.totalSlots));
  const unseenValue = Math.min(input.unseenInSuit, maxUnseenAllowed);

  const applyPreset = (preset: SameTwoPreset) => {
    setActivePresetId(preset.id);
    setInput({ ...preset.input });
    setMySuitLength(preset.mySuitLength);
    setPlayedInSuit(preset.playedInSuit);
  };

  const updateInput = (patch: Partial<SameTwoCalcInput>) => {
    setActivePresetId(null);
    if (patch.unseenInSuit !== undefined) {
      const nextUnseen = Math.max(0, Math.min(12, patch.unseenInSuit));
      const nextMyLen = Math.min(mySuitLength, 13 - nextUnseen);
      setMySuitLength(nextMyLen);
      setPlayedInSuit(Math.max(0, 13 - nextMyLen - nextUnseen));
    }
    setInput(prev => {
      const next = { ...prev, ...patch };
      const nextFollowers = 5 - next.seatPosition;
      if (next.knownVoidBehind > nextFollowers) {
        next.knownVoidBehind = nextFollowers;
      }
      if (next.seatPosition === 1) {
        next.priorSuitBroken = false;
      }
      return next;
    });
  };

  const updateMySuitLength = (nextLenRaw: number) => {
    const nextLen = Math.max(0, Math.min(10, nextLenRaw));
    let nextPlayed = Math.min(playedInSuit, 13 - nextLen);
    let nextUnseen = Math.max(0, 13 - nextLen - nextPlayed);
    if (nextUnseen > maxUnseenAllowed) {
      nextUnseen = maxUnseenAllowed;
      nextPlayed = Math.max(0, 13 - nextLen - nextUnseen);
    }
    setActivePresetId(null);
    setMySuitLength(nextLen);
    setPlayedInSuit(nextPlayed);
    setInput(prev => ({ ...prev, unseenInSuit: nextUnseen }));
  };

  const updatePlayedInSuit = (nextPlayedRaw: number) => {
    const maxPlayedAllowed = 13 - mySuitLength;
    const minPlayedAllowed = Math.max(0, 13 - mySuitLength - maxUnseenAllowed);
    const nextPlayed = Math.max(minPlayedAllowed, Math.min(maxPlayedAllowed, nextPlayedRaw));
    const nextUnseen = Math.max(0, 13 - mySuitLength - nextPlayed);
    setActivePresetId(null);
    setPlayedInSuit(nextPlayed);
    setInput(prev => ({ ...prev, unseenInSuit: nextUnseen }));
  };

  const chartData = useMemo(
    () =>
      result.curveByUnseen.map(pt => ({
        unseen: pt.unseen,
        label: `${pt.unseen}枚`,
        followPct: Number((pt.followProb * 100).toFixed(1)),
        cleanWinPct: Number((pt.cleanWinProb * 100).toFixed(1)),
        isCurrent: pt.isCurrent,
      })),
    [result.curveByUnseen],
  );

  const shapeChartData = useMemo(
    () =>
      result.suitLengthDistributions.slice(0, 10).map(d => {
        const followSurvivePct = Number((d.followSurviveProb * 100).toFixed(1));
        const totalPct = Number((d.prob * 100).toFixed(1));
        const brokenOrVoidPct = Number(Math.max(0, (d.prob - d.followSurviveProb) * 100).toFixed(1));
        return {
          shape: d.shape,
          totalPct,
          followSurvivePct,
          brokenOrVoidPct,
          conditionalPct: Number((d.conditionalSurviveRate * 100).toFixed(1)),
          kittyCards: d.kittyCards,
        };
      }),
    [result.suitLengthDistributions],
  );

  const shapeRowsWithCumulative = useMemo(() => {
    let cum = 0;
    return result.suitLengthDistributions.map((d, idx) => {
      cum = Math.min(1, cum + d.prob);
      return { ...d, rank: idx + 1, cumulativeProb: cum };
    });
  }, [result.suitLengthDistributions]);

  const displayedShapeRows = showAllShapes
    ? shapeRowsWithCumulative
    : shapeRowsWithCumulative.slice(0, 8);

  const verdictStyle = verdictBannerStyle(result.verdictCode);

  const topNCoverage = useMemo(
    () => computeTopNCoverage(result.suitLengthDistributions),
    [result.suitLengthDistributions],
  );

  const activePresetDesc = activePresetId
    ? SAME_TWO_PRESETS.find(p => p.id === activePresetId)?.description
    : null;

  return (
    <section
      aria-labelledby="same-two-calc-heading"
      className="mb-6 p-5 sm:p-6 rounded-xl border border-[#e1bc70]/45 bg-[#0b231c]"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-4 border-b border-white/10">
        <div>
          <h2
            id="same-two-calc-heading"
            className="text-lg sm:text-xl font-bold text-white flex items-center gap-2"
          >
            <Calculator className="w-5 h-5 text-[#e1bc70] shrink-0" />
            2が回る確率計算機（セイム2成立シミュレーター）
          </h2>
          <p className="text-xs text-[#9cb5a9] mt-1">
            局面条件（何トリック目・手番位置・未出枚数・裏札・上位役札）から超幾何DPでセイム2成立率と安全勝率を厳密計算
          </p>
        </div>
        <button
          type="button"
          onClick={() => applyPreset(initialPreset)}
          className="min-h-[40px] self-start sm:self-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-[#081a15] hover:border-[#e1bc70]/50 text-xs font-semibold text-[#e1bc70] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          初期局面に戻す
        </button>
      </div>

      {/* 3-Part Visual Summary Header */}
      <LabSummaryHeader
        testIdPrefix="same-two-summary"
        whatLabel="セイム2成立・安全勝率計算"
        whatText="後続人数・未出枚数・既知ボイド・裏札未知数・未出役札から、超幾何DPで『2が回る確率』と『役札に上書きされない安全勝率』を厳密算出します。"
        resultHeadline={
          result.sameTwoRuleActive
            ? `成立 ${formatPct(result.sameTwoActivateProb)} / 安全勝率 ${formatPct(result.cleanWinProb)}`
            : `1T無効（全員フォロー ${formatPct(result.allFollowProb)}）`
        }
        resultTone={
          !result.sameTwoRuleActive
            ? 'neutral'
            : result.cleanWinProb >= 0.7
              ? 'good'
              : result.cleanWinProb >= 0.45
                ? 'gold'
                : 'warn'
        }
        resultDetail={`${result.verdictLabel} · ${formatApproxOdds(
          result.sameTwoRuleActive ? result.cleanWinProb : result.allFollowProb,
        )}`}
        premiseItems={[
          { label: '出す札', value: `${input.suit}2` },
          {
            label: '契約 / トリック',
            value: `${input.contractSuit === 'NT' ? 'NT' : `切札${input.contractSuit}`} · ${input.trickNo + 1}T目`,
          },
          {
            label: '手番位置',
            value: `${input.seatPosition}番手 (後続${result.remainingFollowers}人)`,
          },
          {
            label: 'スート枚数',
            value: `自${mySuitLength} · 未出${result.effectiveUnseen} · 既${playedInSuit}`,
          },
          {
            label: '裏札 / ボイド',
            value: `${input.unknownKittyCount === 0 ? 'ナポ(裏0)' : `裏${input.unknownKittyCount}`} · 既知${input.knownVoidBehind}人`,
          },
          {
            label: '上位脅威',
            value: result.activeKillers.length > 0 ? result.activeKillers.join('・') : 'なし',
          },
        ]}
      />

      {/* Quick Presets */}
      <div className="mt-4">
        <div className="text-xs font-semibold text-[#9cb5a9] mb-2">よくある局面プリセット</div>
        <div
          role="group"
          aria-label="セイム2局面プリセット"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5 p-1 rounded-lg bg-[#071813] border border-white/10"
        >
          {SAME_TWO_PRESETS.map(preset => {
            const active = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => applyPreset(preset)}
                className={`min-h-[40px] px-2 py-1.5 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap truncate cursor-pointer ${
                  active
                    ? 'bg-[#e1bc70] text-[#0c2019] font-bold shadow-sm'
                    : 'text-[#c4d5cc] hover:text-white hover:bg-white/5'
                }`}
                title={preset.label}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        {activePresetDesc && (
          <p className="text-xs text-[#b7cabf] mt-2 leading-relaxed">{activePresetDesc}</p>
        )}
      </div>

      {/* Core Situation Controls */}
      <div className="mt-4 pt-4 border-t border-white/10 space-y-3.5 text-xs">
        {/* Row 1: Suit + Contract + Kitty */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#9cb5a9] whitespace-nowrap">出す2:</span>
              <div
                role="group"
                aria-label="出す2のスート"
                className="flex items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10"
              >
                {SUITS.map(s => {
                  const active = input.suit === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={active}
                      aria-label={`${s}2`}
                      onClick={() => updateInput({ suit: s })}
                      className={`min-h-[36px] min-w-[42px] px-2 py-1 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#1a4738] text-white border border-[#83e3b4]/50'
                          : 'text-[#9eb5aa] hover:bg-white/5'
                      }`}
                    >
                      <span className={active ? '' : suitColorOnDark(s)}>{s}2</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-semibold text-[#9cb5a9] whitespace-nowrap">契約:</span>
              <div
                role="group"
                aria-label="計算機の契約種別"
                className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10"
              >
                {CONTRACT_OPTIONS.map(opt => {
                  const active = input.contractSuit === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateInput({ contractSuit: opt.value })}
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

          <div className="flex items-center gap-2">
            <span className="font-semibold text-[#9cb5a9] whitespace-nowrap">裏札:</span>
            <div
              role="group"
              aria-label="裏札の未知枚数"
              className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#071813] border border-white/10"
            >
              {KITTY_OPTIONS.map(opt => {
                const active = input.unknownKittyCount === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateInput({ unknownKittyCount: opt.value })}
                    className={`min-h-[36px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#1a4738] text-white border border-[#83e3b4]/45'
                        : 'text-[#9eb5aa] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Row 2: Trick Number + Seat Position */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          <div className="p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="font-semibold text-[#cbd8d1]">トリック進行（各家の残り手札）</span>
              <span className="font-mono-num tabular-nums text-[#83e3b4] font-bold">
                第{input.trickNo + 1}トリック · 各家残 {result.handSize}枚
              </span>
            </div>
            <div role="group" aria-label="トリック進行選択" className="grid grid-cols-5 sm:grid-cols-10 gap-1">
              {Array.from({ length: 10 }, (_, idx) => {
                const active = input.trickNo === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateInput({ trickNo: idx })}
                    className={`min-h-[34px] px-1.5 py-1 rounded-md font-mono-num tabular-nums text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#e1bc70] text-[#0c2019] font-bold'
                        : idx === 0
                          ? 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
                          : 'bg-[#071813] text-[#cbd8d1] border border-white/10 hover:text-white'
                    }`}
                  >
                    {idx + 1}T
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="font-semibold text-[#cbd8d1]">自分の手番位置（後続の残り人数）</span>
              <span className="font-mono-num tabular-nums text-[#f4d78e] font-bold">
                先出し済 {result.alreadyPlayedSeats}人 · 後続 {result.remainingFollowers}人
              </span>
            </div>
            <div role="group" aria-label="手番位置選択" className="flex flex-wrap gap-1">
              {SEAT_OPTIONS.map(opt => {
                const active = input.seatPosition === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateInput({ seatPosition: opt.value })}
                    className={`min-h-[34px] flex-1 px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#1a4738] text-white border border-[#83e3b4]/55'
                        : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Row 3: Unseen in Suit + Known Voids + Killer Card Threat */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
          {/* Self Suit-Length + Played + Unseen count stepper/slider */}
          <div className="lg:col-span-5 p-3 rounded-lg bg-[#081a15] border border-white/10 space-y-2.5">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <span className="font-semibold text-[#cbd8d1] whitespace-nowrap">
                  自分の{input.suit}スート長
                </span>
                <span className="font-mono-num tabular-nums text-[11px] text-[#f4d78e] font-bold whitespace-nowrap">
                  自手 {mySuitLength}枚 · 既出 {playedInSuit}枚 · 未出 {unseenValue}枚
                </span>
              </div>
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5, 6].map(len => {
                  const active = mySuitLength === len;
                  return (
                    <button
                      key={len}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateMySuitLength(len)}
                      className={`min-h-[32px] flex-1 px-1 py-1 rounded font-mono-num tabular-nums text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#e1bc70] text-[#0c2019] font-bold'
                          : 'bg-[#071813] text-[#cbd8d1] border border-white/10 hover:text-white'
                      }`}
                    >
                      {len}枚
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-label="自手スート長を1枚減らす"
                  disabled={mySuitLength <= 0}
                  onClick={() => updateMySuitLength(mySuitLength - 1)}
                  className="min-h-[32px] min-w-[32px] shrink-0 flex items-center justify-center rounded border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  aria-label="自手スート長を1枚増やす"
                  disabled={mySuitLength >= 10}
                  onClick={() => updateMySuitLength(mySuitLength + 1)}
                  className="min-h-[32px] min-w-[32px] shrink-0 flex items-center justify-center rounded border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="pt-2 border-t border-white/10">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="same-two-unseen-range" className="font-semibold text-[#cbd8d1]">
                  {input.suit}の未出枚数（他家残＋裏札）
                </label>
                <div className="flex items-center gap-1.5 font-mono-num tabular-nums text-[11px] text-[#9cb5a9]">
                  <span>既出:</span>
                  <button
                    type="button"
                    aria-label="既出枚数を1減らす"
                    disabled={playedInSuit <= Math.max(0, 13 - mySuitLength - maxUnseenAllowed)}
                    onClick={() => updatePlayedInSuit(playedInSuit - 1)}
                    className="min-h-[24px] min-w-[24px] flex items-center justify-center rounded border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Minus className="w-2.5 h-2.5" />
                  </button>
                  <span className="min-w-[28px] text-center font-bold text-[#d6e3dc]">
                    {playedInSuit}枚
                  </span>
                  <button
                    type="button"
                    aria-label="既出枚数を1増やす"
                    disabled={playedInSuit >= 13 - mySuitLength}
                    onClick={() => updatePlayedInSuit(playedInSuit + 1)}
                    className="min-h-[24px] min-w-[24px] flex items-center justify-center rounded border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Plus className="w-2.5 h-2.5" />
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="未出枚数を1減らす"
                  disabled={unseenValue <= 0}
                  onClick={() => updateInput({ unseenInSuit: Math.max(0, unseenValue - 1) })}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <input
                  id="same-two-unseen-range"
                  type="range"
                  min={0}
                  max={maxUnseenAllowed}
                  step={1}
                  value={unseenValue}
                  onChange={e => updateInput({ unseenInSuit: Number(e.target.value) })}
                  className="flex-1 accent-[#e1bc70] cursor-pointer"
                />
                <button
                  type="button"
                  aria-label="未出枚数を1増やす"
                  disabled={unseenValue >= maxUnseenAllowed}
                  onClick={() => updateInput({ unseenInSuit: Math.min(maxUnseenAllowed, unseenValue + 1) })}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-white/15 bg-[#071813] text-white hover:border-[#e1bc70]/50 disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <div className="min-w-[52px] text-right font-mono-num tabular-nums text-base font-bold text-[#f4d78e]">
                  {unseenValue}枚
                </div>
              </div>
            </div>
          </div>

          {/* Known Voids Behind + Prior Broken */}
          <div className="lg:col-span-3 p-3 rounded-lg bg-[#081a15] border border-white/10 flex flex-col justify-between">
            <div>
              <div className="font-semibold text-[#cbd8d1] mb-2">後続の既知ボイド人数</div>
              <div role="group" aria-label="後続の既知ボイド人数" className="grid grid-cols-5 gap-1">
                {[0, 1, 2, 3, 4].map(v => {
                  const disabled = v > result.remainingFollowers;
                  const active = input.knownVoidBehind === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={disabled}
                      aria-pressed={active}
                      onClick={() => updateInput({ knownVoidBehind: v })}
                      className={`min-h-[34px] px-1 py-1 rounded-md font-mono-num tabular-nums text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                        active
                          ? 'bg-[#e1bc70]/25 text-[#f4d78e] border border-[#e1bc70]/55'
                          : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
                      }`}
                    >
                      {v}人
                    </button>
                  );
                })}
              </div>
            </div>
            {input.seatPosition > 1 && (
              <button
                type="button"
                aria-pressed={!!input.priorSuitBroken}
                onClick={() => updateInput({ priorSuitBroken: !input.priorSuitBroken })}
                className={`mt-2.5 min-h-[34px] px-2.5 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  input.priorSuitBroken
                    ? 'bg-[#f87171]/25 text-[#fca5a5] border border-[#f87171]/55'
                    : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
                }`}
              >
                {input.priorSuitBroken ? '先手スート割れ中(0%)' : '先手は全員フォロー中'}
              </button>
            )}
          </div>

          {/* Applicable Killer Role Cards */}
          <div className="lg:col-span-4 p-3 rounded-lg bg-[#081a15] border border-white/10">
            <div className="flex items-center gap-1.5 font-semibold text-[#cbd8d1] mb-2">
              <ShieldAlert className="w-3.5 h-3.5 text-[#f4d78e] shrink-0" />
              <span>同スート上書き役札の未出状況</span>
            </div>
            {result.applicableKillers.length === 0 ? (
              <p className="text-xs text-[#83e3b4] leading-relaxed">
                この契約・スートではセイム2を上回る同スート役札はありません（1周回れば確定勝ち）。
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {result.applicableKillers.map(k => {
                    const checked =
                      (k.key === 'mighty' && !!input.unseenMighty) ||
                      (k.key === 'trumpJ' && !!input.unseenTrumpJ) ||
                      (k.key === 'uraJ' && !!input.unseenUraJ);
                    return (
                      <button
                        key={k.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => {
                          if (k.key === 'mighty') updateInput({ unseenMighty: !input.unseenMighty });
                          if (k.key === 'trumpJ') updateInput({ unseenTrumpJ: !input.unseenTrumpJ });
                          if (k.key === 'uraJ') updateInput({ unseenUraJ: !input.unseenUraJ });
                        }}
                        className={`min-h-[34px] px-3 py-1 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                          checked
                            ? 'bg-[#f87171]/25 text-[#fca5a5] border border-[#f87171]/55'
                            : 'bg-[#071813] text-[#9eb5aa] border border-white/10 hover:text-white'
                        }`}
                      >
                        {k.id}（{k.roleLabel}）: {checked ? '未出(警戒)' : '自手/既出'}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-[#9cb5a9] leading-relaxed">
                  全員フォローしても未出の役札が後続の手札にあると2が上書きされます（♥Q単体ではセイム2を破れません）。
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Verdict Strip */}
      <div className={`mt-4 p-4 rounded-xl border ${verdictStyle.container}`}>
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
          <div className={`text-base font-bold ${verdictStyle.title}`}>
            判定: {result.verdictLabel}
          </div>
          <div className="font-mono-num tabular-nums text-xs text-[#cbd8d1]">
            総探索スロット {result.totalSlots}枠（後続 {result.remainingFollowers}人×{result.handSize}枚
            {result.alreadyPlayedSeats > 0 ? ` ＋ 先手残 ${result.alreadyPlayedSeats}人×${Math.max(0, result.handSize - 1)}枚` : ''}
            {input.unknownKittyCount > 0 ? ` ＋ 裏札 ${input.unknownKittyCount}枚` : ''}）
          </div>
        </div>
        <p className="text-xs text-[#d6e3dc] mt-1.5 leading-relaxed">{result.verdictDetail}</p>
      </div>

      {/* Primary 4-Column KPI Strip */}
      <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-px bg-white/10 rounded-lg overflow-hidden border border-white/10">
        <div className="p-3.5 bg-[#081a15]">
          <div className="text-[11px] text-[#9cb5a9]">2が回る確率（セイム2発動）</div>
          <div
            data-testid="same-two-activate-prob"
            className={`font-mono-num tabular-nums text-2xl sm:text-3xl font-bold mt-1 ${
              result.sameTwoActivateProb >= 0.7
                ? 'text-[#83e3b4]'
                : result.sameTwoActivateProb >= 0.45
                  ? 'text-[#f4d78e]'
                  : 'text-[#fca5a5]'
            }`}
          >
            {formatPct(result.sameTwoActivateProb)}
          </div>
          <div className="relative h-2 w-full rounded-full bg-white/10 overflow-hidden mt-2">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                result.sameTwoActivateProb >= 0.7
                  ? 'bg-[#83e3b4]'
                  : result.sameTwoActivateProb >= 0.45
                    ? 'bg-[#e1bc70]'
                    : 'bg-[#f87171]'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, result.sameTwoActivateProb * 100))}%` }}
            />
            <span className="absolute top-0 bottom-0 left-1/2 w-px bg-white/35" aria-hidden="true" />
            <span className="absolute top-0 bottom-0 left-3/4 w-px bg-white/35" aria-hidden="true" />
          </div>
          <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1.5">
            {result.sameTwoRuleActive
              ? `${formatApproxOdds(result.sameTwoActivateProb)} · 後続${result.remainingFollowers}人フォロー`
              : `全員フォロー率 ${formatPct(result.allFollowProb)}（1T無効）`}
          </div>
        </div>

        <div className="p-3.5 bg-[#081a15]">
          <div className="text-[11px] text-[#9cb5a9]">安全勝率（役札上書き回避）</div>
          <div
            data-testid="same-two-clean-win-prob"
            className="font-mono-num tabular-nums text-2xl sm:text-3xl font-bold text-white mt-1"
          >
            {formatPct(result.cleanWinProb)}
          </div>
          <div className="relative h-2 w-full rounded-full bg-white/10 overflow-hidden mt-2">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                result.cleanWinProb >= 0.7
                  ? 'bg-[#83e3b4]'
                  : result.cleanWinProb >= 0.45
                    ? 'bg-[#e1bc70]'
                    : 'bg-[#f87171]'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, result.cleanWinProb * 100))}%` }}
            />
            <span className="absolute top-0 bottom-0 left-1/2 w-px bg-white/35" aria-hidden="true" />
            <span className="absolute top-0 bottom-0 left-3/4 w-px bg-white/35" aria-hidden="true" />
          </div>
          <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1.5">
            {result.activeKillers.length > 0
              ? `役札後続リスク ${formatPct(result.killerBehindProb)} (${result.activeKillers.join('・')})`
              : `${formatApproxOdds(result.cleanWinProb)} · 対抗役札なし`}
          </div>
        </div>

        <div className="p-3.5 bg-[#081a15]">
          <div className="text-[11px] text-[#9cb5a9]">誰かに枯れられる確率</div>
          <div className="font-mono-num tabular-nums text-2xl sm:text-3xl font-bold text-[#fca5a5] mt-1">
            {formatPct(result.anyFollowerVoidProb)}
          </div>
          <div className="relative h-2 w-full rounded-full bg-white/10 overflow-hidden mt-2">
            <div
              className="h-full rounded-full bg-[#f87171] transition-all duration-200"
              style={{ width: `${Math.min(100, Math.max(0, result.anyFollowerVoidProb * 100))}%` }}
            />
            <span className="absolute top-0 bottom-0 left-1/2 w-px bg-white/35" aria-hidden="true" />
          </div>
          <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1.5">
            {formatApproxOdds(result.anyFollowerVoidProb)} · 期待 {result.expectedVoidFollowers.toFixed(2)}人
          </div>
        </div>

        <div className="p-3.5 bg-[#081a15]">
          <div className="text-[11px] text-[#9cb5a9]">視点別（ナポ裏0 vs 連合裏2）</div>
          <div className="font-mono-num tabular-nums text-lg sm:text-xl font-bold text-[#f4d78e] mt-1.5 leading-tight">
            {formatPct(result.kittyComparison.napCleanWinProb)}
            <span className="text-[#9cb5a9] text-xs font-normal mx-1">/</span>
            <span className="text-[#cbd8d1]">{formatPct(result.kittyComparison.allyCleanWinProb)}</span>
          </div>
          <div className="mt-2 space-y-1">
            <div className="flex items-center gap-1.5 text-[10px] font-mono-num tabular-nums">
              <span className="text-[#83e3b4] w-9 shrink-0">ナポ</span>
              <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#83e3b4]"
                  style={{ width: `${Math.min(100, Math.max(0, result.kittyComparison.napCleanWinProb * 100))}%` }}
                />
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-mono-num tabular-nums">
              <span className="text-[#cbd8d1] w-9 shrink-0">連合</span>
              <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#e1bc70]"
                  style={{ width: `${Math.min(100, Math.max(0, result.kittyComparison.allyCleanWinProb * 100))}%` }}
                />
              </div>
            </div>
          </div>
          <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-1">
            裏札把握で +{formatPct(Math.max(0, result.kittyComparison.napCleanWinProb - result.kittyComparison.allyCleanWinProb))}
          </div>
        </div>
      </div>

      {/* 2-Column Analytical Breakdown */}
      <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Left: Void Count Breakdown + Seat Position Comparison */}
        <div className="space-y-4">
          <div className="p-4 rounded-lg bg-[#081a15] border border-white/10">
            <h3 className="text-xs font-bold text-white mb-3">後続の枯れ人数ごとの確率分布</h3>
            <div className="space-y-2.5">
              {result.voidBreakdown.map(row => {
                const pct = Math.min(100, Math.max(0, row.prob * 100));
                return (
                  <div key={row.voidCount} className="text-xs">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className={row.voidCount === 0 ? 'font-bold text-[#83e3b4]' : 'text-[#cbd8d1]'}>
                        {row.label}
                      </span>
                      <span className="font-mono-num tabular-nums font-bold text-white">
                        {formatPct(row.prob)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-200 ${
                          row.voidCount === 0
                            ? 'bg-[#83e3b4]'
                            : row.voidCount === 1
                              ? 'bg-[#e1bc70]'
                              : 'bg-[#f87171]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-white/10 bg-[#081a15]">
            <div className="px-3.5 py-2.5 border-b border-white/10 flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-bold text-white">手番位置別の成立率比較</h3>
              <span className="font-mono-num tabular-nums text-[11px] text-[#9cb5a9]">
                未出 {result.effectiveUnseen}枚 / {input.trickNo + 1}T目
              </span>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9]">
                  <th className="py-2 px-3 font-semibold">手番位置</th>
                  <th className="py-2 px-2 font-semibold text-right">後続</th>
                  <th className="py-2 px-2 font-semibold text-right">全員フォロー</th>
                  <th className="py-2 px-3 font-semibold text-right">安全勝率</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 font-mono-num tabular-nums">
                {result.seatComparison.map(row => (
                  <tr
                    key={row.seatPosition}
                    onClick={() => updateInput({ seatPosition: row.seatPosition })}
                    className={`cursor-pointer transition-colors ${
                      row.isCurrent ? 'bg-[#12362a]/85' : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <td className="py-2 px-3 font-sans whitespace-nowrap">
                      <span className={row.isCurrent ? 'font-bold text-[#f4d78e]' : 'text-[#d6e3dc]'}>
                        {row.label}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right text-[#9cb5a9]">{row.remainingFollowers}人</td>
                    <td className="py-2 px-2 text-right text-[#83e3b4] font-semibold">
                      {formatPct(row.followProb)}
                    </td>
                    <td className="py-2 px-3 text-right text-white font-bold">
                      {formatPct(row.cleanWinProb)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right: Unseen Count Sensitivity Chart */}
        <div className="p-4 rounded-lg bg-[#081a15] border border-white/10 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h3 className="text-xs font-bold text-white">
              未出枚数ごとの「2が回る確率」推移
            </h3>
            <span className="text-[11px] text-[#9cb5a9]">
              棒: 全員フォロー率 · 線: 役札回避勝率
            </span>
          </div>
          {chartData.length === 0 ? (
            <div className="flex-1 min-h-[260px] flex items-center justify-center text-xs text-[#9cb5a9]">
              表示できる組み合わせがありません
            </div>
          ) : (
            <div className="flex-1 min-h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: '#9cb5a9', fontSize: 11 }}
                    axisLine={{ stroke: 'rgba(255,255,255,0.15)' }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tickFormatter={v => `${v}%`}
                    tick={{ fill: '#9cb5a9', fontSize: 11 }}
                    axisLine={{ stroke: 'rgba(255,255,255,0.15)' }}
                  />
                  <Tooltip content={<UnseenCurveTooltip />} />
                  <Bar dataKey="followPct" radius={[4, 4, 0, 0]} maxBarSize={32}>
                    {chartData.map(entry => (
                      <Cell
                        key={entry.unseen}
                        fill={entry.isCurrent ? '#e1bc70' : '#2a6b54'}
                      />
                    ))}
                  </Bar>
                  <Line
                    type="monotone"
                    dataKey="cleanWinPct"
                    stroke="#83e3b4"
                    strokeWidth={2}
                    dot={{ r: 3, fill: '#83e3b4' }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="mt-2 pt-2.5 border-t border-white/10 text-[11px] text-[#9cb5a9] leading-relaxed">
            黄色棒が現在選択中の未出枚数（{result.effectiveUnseen}枚）。未出枚数が1枚減るだけで確率が急落する境界線（特に9枚→8枚）を把握できます。
          </div>
        </div>
      </div>

      {/* Surrounding Players Suit-Length Combination Probability Distribution */}
      <div className="mt-6 pt-5 border-t border-white/10">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-3.5">
          <div>
            <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#e1bc70] shrink-0" />
              周りのプレイヤー4人のスート長組み合わせ・確率分布
            </h3>
            <p className="text-xs text-[#9cb5a9] mt-0.5">
              自手 {mySuitLength}枚（既出 {playedInSuit}枚・未出 {result.effectiveUnseen}枚）のとき、他家4人が持つ残枚数の偏り方（全{result.suitLengthDistributions.length}通り）を厳密集計
            </p>
          </div>
          {result.suitLengthDistributions.length > 8 && (
            <button
              type="button"
              onClick={() => setShowAllShapes(v => !v)}
              className="min-h-[34px] self-start sm:self-auto px-3 py-1 rounded-lg border border-white/15 bg-[#081a15] hover:border-[#e1bc70]/50 text-xs font-semibold text-[#e1bc70] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showAllShapes
                ? '上位8パターンのみに戻す'
                : `全${result.suitLengthDistributions.length}パターンを表示`}
            </button>
          )}
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-white/10 rounded-lg overflow-hidden border border-white/10 mb-4">
          <div className="p-3 bg-[#081a15]">
            <div className="text-[11px] text-[#9cb5a9]">最頻の組み合わせ（他家4人の枚数）</div>
            <div
              data-testid="top-suit-shape"
              className="font-mono-num tabular-nums text-xl font-bold text-[#f4d78e] mt-0.5"
            >
              {result.mostLikelyShape ? result.mostLikelyShape.shape : '—'}
              {result.mostLikelyShape && (
                <span className="text-sm text-white ml-2">
                  ({formatPct(result.mostLikelyShape.prob)})
                </span>
              )}
            </div>
            <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-0.5">
              {result.mostLikelyShape
                ? `この形での全員フォロー率 ${formatPct(result.mostLikelyShape.conditionalSurviveRate)}`
                : '該当パターンなし'}
            </div>
          </div>

          <div className="p-3 bg-[#081a15]">
            <div className="text-[11px] text-[#9cb5a9]">誰かに5枚以上偏在する確率</div>
            <div
              data-testid="five-plus-prob"
              className="font-mono-num tabular-nums text-xl font-bold text-white mt-0.5"
            >
              {formatPct(result.anyOpponentFivePlusProb)}
            </div>
            <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-0.5">
              他家最長スート期待値 {result.expectedMaxOpponentLength.toFixed(2)}枚
            </div>
          </div>

          <div className="p-3 bg-[#081a15]">
            <div className="text-[11px] text-[#9cb5a9]">他家4人の誰かが0枚（枯れ）の確率</div>
            <div
              data-testid="any-zero-prob"
              className="font-mono-num tabular-nums text-xl font-bold text-[#fca5a5] mt-0.5"
            >
              {formatPct(result.anyOpponentZeroProb)}
            </div>
            <div className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0] mt-0.5">
              {input.unknownKittyCount > 0
                ? `裏札${input.unknownKittyCount}枚に吸われる可能性込み`
                : '裏札は0枚未知（他家4人のみで配分）'}
            </div>
          </div>
        </div>

        {/* Top-N Pattern Coverage Bar */}
        {topNCoverage.totalPatterns > 0 && (
          <div
            data-testid="same-two-topn-coverage"
            className="mb-4 p-3 rounded-lg border border-white/10 bg-[#081a15]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
              <span className="font-semibold text-[#cbd8d1]">頻出パターンの累積カバー率</span>
              <span className="font-mono-num tabular-nums text-[11px] text-[#b8cbc0]">
                上位3位 <strong className="text-[#f4d78e]">{formatPct(topNCoverage.top3Prob)}</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/25">·</span>
                上位5位 <strong className="text-[#83e3b4]">{formatPct(topNCoverage.top5Prob)}</strong>
                <span aria-hidden="true" className="mx-1.5 text-white/25">·</span>
                上位8位 <strong className="text-white">{formatPct(topNCoverage.top8Prob)}</strong>
                <span className="text-[#8da79a] ml-1.5">（全{topNCoverage.totalPatterns}通り）</span>
              </span>
            </div>
            <div className="relative h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#2a6b54]"
                style={{ width: `${Math.min(100, Math.max(0, topNCoverage.top8Prob * 100))}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#83e3b4]"
                style={{ width: `${Math.min(100, Math.max(0, topNCoverage.top5Prob * 100))}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#e1bc70]"
                style={{ width: `${Math.min(100, Math.max(0, topNCoverage.top3Prob * 100))}%` }}
              />
            </div>
          </div>
        )}

        {/* Distribution Chart + Table */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-5 p-4 rounded-lg bg-[#081a15] border border-white/10 flex flex-col">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h4 className="text-xs font-bold text-white">上位10パターンの確率分布</h4>
              <span className="text-[11px] text-[#9cb5a9]">
                緑: 2成立維持 · 赤: 枯れ/不成立
              </span>
            </div>
            {shapeChartData.length === 0 ? (
              <div className="h-[290px] flex items-center justify-center text-xs text-[#9cb5a9]">
                表示できる組み合わせがありません
              </div>
            ) : (
              <div className="h-[290px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={shapeChartData}
                    layout="vertical"
                    margin={{ top: 4, right: 16, left: 6, bottom: 0 }}
                  >
                    <CartesianGrid stroke="rgba(255,255,255,0.08)" strokeDasharray="3 3" horizontal={false} />
                    <XAxis
                      type="number"
                      domain={[0, 'auto']}
                      tickFormatter={v => `${v}%`}
                      tick={{ fill: '#9cb5a9', fontSize: 11 }}
                      axisLine={{ stroke: 'rgba(255,255,255,0.15)' }}
                    />
                    <YAxis
                      type="category"
                      dataKey="shape"
                      interval={0}
                      width={62}
                      tick={{ fill: '#e2ece7', fontSize: 11, fontFamily: 'monospace' }}
                      axisLine={{ stroke: 'rgba(255,255,255,0.15)' }}
                    />
                    <Tooltip content={<ShapeDistTooltip />} />
                    <Bar dataKey="followSurvivePct" stackId="shape" fill="#83e3b4" barSize={16} />
                    <Bar dataKey="brokenOrVoidPct" stackId="shape" fill="#f87171" radius={[0, 3, 3, 0]} barSize={16} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="lg:col-span-7 overflow-x-auto rounded-lg border border-white/10 bg-[#081a15]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[11px] text-[#9cb5a9]">
                  <th className="py-2 px-3 font-semibold">#</th>
                  <th className="py-2 px-2 font-semibold">他家4人の組み合わせ</th>
                  <th className="py-2 px-2 font-semibold text-right">出現確率</th>
                  <th className="py-2 px-2 font-semibold text-right">累積</th>
                  <th className="py-2 px-2 font-semibold text-right">フォロー維持率</th>
                  {input.unknownKittyCount > 0 && (
                    <th className="py-2 px-3 font-semibold text-right">裏札</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 font-mono-num tabular-nums">
                {displayedShapeRows.map(row => (
                  <tr
                    key={row.shape}
                    className={
                      row.rank === 1
                        ? 'bg-[#12362a]/70'
                        : row.hasAnyZero
                          ? 'bg-[#221518]/35'
                          : 'hover:bg-white/[0.03]'
                    }
                  >
                    <td className="py-2 px-3 text-[#9cb5a9]">{row.rank}</td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      <span
                        className={`font-bold ${
                          row.rank === 1
                            ? 'text-[#f4d78e]'
                            : row.hasAnyZero
                              ? 'text-[#fca5a5]'
                              : 'text-white'
                        }`}
                      >
                        {row.shape}
                      </span>
                      <span className="text-[11px] text-[#9cb5a9] font-sans ml-2">
                        {row.hasAnyZero ? '0枚あり' : `最長${row.maxLength}枚`}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right font-bold text-white">
                      {formatPct(row.prob)}
                    </td>
                    <td className="py-2 px-2 text-right text-[#9cb5a9]">
                      {formatPct(row.cumulativeProb)}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-semibold ${
                        row.conditionalSurviveRate >= 0.999
                          ? 'text-[#83e3b4]'
                          : row.conditionalSurviveRate > 0
                            ? 'text-[#f4d78e]'
                            : 'text-[#fca5a5]'
                      }`}
                    >
                      {formatPct(row.conditionalSurviveRate)}
                    </td>
                    {input.unknownKittyCount > 0 && (
                      <td className="py-2 px-3 text-right text-[#cbd8d1]">
                        {row.kittyCards}枚
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
