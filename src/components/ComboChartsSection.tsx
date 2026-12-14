import { useMemo } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  buildComboChartSeries,
  type SuitComboPanelResult,
} from '../game/combo-simulator.ts';

interface ComboChartsSectionProps {
  analysis: SuitComboPanelResult;
}

interface CustomTooltipPayloadItem {
  name?: string;
  value?: number;
  dataKey?: string;
  color?: string;
  payload?: Record<string, any>;
}

function ProgressionTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="rounded-lg border border-[#e1bc70]/45 bg-[#071813]/95 px-3 py-2.5 text-xs shadow-lg backdrop-blur-sm">
      <div className="font-bold text-white mb-1.5">{label}</div>
      <div className="space-y-1 font-mono-num tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#83e3b4]">巡目勝率</span>
          <span className="font-bold text-white">{Number(row.roundWinRate).toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#f4d78e]">連取維持率</span>
          <span className="font-bold text-[#f4d78e]">{Number(row.streakWinRate).toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#93c5fd]">累積獲得期待</span>
          <span className="font-bold text-[#93c5fd]">{Number(row.cumulativeExpectedTricks).toFixed(2)} トリック</span>
        </div>
        <div className="flex items-center justify-between gap-4 pt-1 border-t border-white/10">
          <span className="text-[#9cb5a9]">脅威札全落下</span>
          <span className="text-[#cbd8d1]">{Number(row.threatsClearedRate).toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

function DistributionTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: CustomTooltipPayloadItem[];
  label?: string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="rounded-lg border border-[#e1bc70]/45 bg-[#071813]/95 px-3 py-2.5 text-xs shadow-lg backdrop-blur-sm">
      <div className="font-bold text-white mb-1.5">獲得トリック数: {label}</div>
      <div className="space-y-1 font-mono-num tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#83e3b4]">ちょうど{label}の確率</span>
          <span className="font-bold text-white">{Number(row.probPct).toFixed(1)}%</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-[#f4d78e]">{label}以上の達成率</span>
          <span className="font-bold text-[#f4d78e]">{Number(row.atLeastPct).toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

export function ComboChartsSection({ analysis }: ComboChartsSectionProps) {
  const series = useMemo(() => buildComboChartSeries(analysis), [analysis]);
  const L = analysis.orderedHandIds.length;

  if (L === 0 || series.roundProgression.length === 0) return null;

  const { runout, simulation } = analysis;

  return (
    <div
      className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch"
      data-testid="combo-recharts-section"
    >
      {/* Chart 1: Round-by-Round Win Rate Progression & Cumulative Expected Tricks */}
      <div className="flex flex-col rounded-lg border border-white/10 bg-[#081a15] p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
          <h3 className="text-sm font-bold text-white">
            勝率推移・累積トリック獲得期待値
          </h3>
          <div className="font-mono-num tabular-nums text-[11px] text-[#9cb5a9]">
            厳密期待 <strong className="text-[#83e3b4]">{runout.expectedTotalRunoutWins.toFixed(2)}勝</strong>
            <span aria-hidden="true" className="mx-1.5 text-white/25">·</span>
            4,000回試行 <strong className="text-[#93c5fd]">{simulation.simExpectedRunoutTricks.toFixed(2)}勝</strong>
          </div>
        </div>

        {/* Clean Unboxed Legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#b5c7bd] mb-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 bg-[#83e3b4]" aria-hidden="true" />
            巡目勝率 (%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-[#f4d78e]" aria-hidden="true" />
            連取維持率 (%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-[#60a5fa]/45 border border-[#93c5fd]" aria-hidden="true" />
            累積期待トリック (右軸)
          </span>
        </div>

        <div className="h-[240px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={series.roundProgression}
              margin={{ top: 8, right: 8, left: -14, bottom: 2 }}
            >
              <defs>
                <linearGradient id="comboWinRateGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#83e3b4" stopOpacity={0.34} />
                  <stop offset="95%" stopColor="#83e3b4" stopOpacity={0.03} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(255,255,255,0.07)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="roundLabel"
                tick={{ fill: '#cbd8d1', fontSize: 11 }}
                axisLine={{ stroke: 'rgba(255,255,255,0.14)' }}
                tickLine={false}
              />
              <YAxis
                yAxisId="pct"
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickFormatter={v => `${v}%`}
                tick={{ fill: '#9cb5a9', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                yAxisId="tricks"
                orientation="right"
                domain={[0, Math.max(1, L)]}
                allowDecimals={false}
                tickFormatter={v => `${v}勝`}
                tick={{ fill: '#93c5fd', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={38}
              />
              <Tooltip content={<ProgressionTooltip />} />
              <Bar
                yAxisId="tricks"
                dataKey="cumulativeExpectedTricks"
                name="累積期待トリック"
                fill="rgba(96, 165, 250, 0.28)"
                stroke="#93c5fd"
                strokeWidth={1}
                radius={[4, 4, 0, 0]}
                barSize={22}
                isAnimationActive={false}
              />
              <Area
                yAxisId="pct"
                type="monotone"
                dataKey="roundWinRate"
                name="巡目勝率"
                stroke="#83e3b4"
                strokeWidth={2.2}
                fill="url(#comboWinRateGrad)"
                dot={{ r: 3.5, fill: '#081a15', stroke: '#83e3b4', strokeWidth: 2 }}
                activeDot={{ r: 5, fill: '#83e3b4', stroke: '#081a15', strokeWidth: 2 }}
                isAnimationActive={false}
              />
              <Line
                yAxisId="pct"
                type="monotone"
                dataKey="streakWinRate"
                name="連取維持率"
                stroke="#f4d78e"
                strokeWidth={2}
                strokeDasharray="5 4"
                dot={{ r: 3, fill: '#f4d78e', stroke: '#081a15', strokeWidth: 1.5 }}
                activeDot={{ r: 5, fill: '#f4d78e' }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Chart 2: Trick Win Probability Distribution & At-Least Survival Curve */}
      <div className="flex flex-col rounded-lg border border-white/10 bg-[#081a15] p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
          <h3 className="text-sm font-bold text-white">
            獲得トリック数の確率分布・達成率推移
          </h3>
          <div className="font-mono-num tabular-nums text-[11px] text-[#9cb5a9]">
            全周完走 <strong className="text-[#f4d78e]">{(simulation.simFullRunoutProb * 100).toFixed(1)}%</strong>
            <span aria-hidden="true" className="mx-1.5 text-white/25">·</span>
            対象 <strong className="text-white">0〜{L}勝</strong>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#b5c7bd] mb-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-[#83e3b4]" aria-hidden="true" />
            ちょうどk勝の確率 (%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-[#e1bc70]" aria-hidden="true" />
            全周完走 ({L}勝)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-0.5 bg-[#f4d78e]" aria-hidden="true" />
            k勝以上の達成率 (%)
          </span>
        </div>

        <div className="h-[240px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={series.winDistribution}
              margin={{ top: 22, right: 14, left: -14, bottom: 2 }}
            >
              <CartesianGrid stroke="rgba(255,255,255,0.07)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="winsLabel"
                tick={{ fill: '#cbd8d1', fontSize: 11 }}
                axisLine={{ stroke: 'rgba(255,255,255,0.14)' }}
                tickLine={false}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickFormatter={v => `${v}%`}
                tick={{ fill: '#9cb5a9', fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<DistributionTooltip />} />
              <ReferenceLine
                x={`${Math.min(L, Math.max(0, Math.round(runout.expectedTotalRunoutWins)))}勝`}
                stroke="#93c5fd"
                strokeDasharray="4 3"
                label={{
                  value: `期待 ${runout.expectedTotalRunoutWins.toFixed(2)}勝`,
                  position: 'top',
                  dy: -4,
                  fill: '#93c5fd',
                  fontSize: 10,
                }}
              />
              <Bar
                dataKey="probPct"
                name="確率"
                radius={[4, 4, 0, 0]}
                barSize={26}
                isAnimationActive={false}
              >
                {series.winDistribution.map(entry => (
                  <Cell
                    key={`cell-${entry.wins}`}
                    fill={
                      entry.isFullSweep
                        ? '#e1bc70'
                        : entry.wins >= Math.ceil(L / 2)
                          ? '#83e3b4'
                          : '#475569'
                    }
                  />
                ))}
              </Bar>
              <Line
                type="monotone"
                dataKey="atLeastPct"
                name="以上達成率"
                stroke="#f4d78e"
                strokeWidth={2.2}
                dot={{ r: 3.5, fill: '#081a15', stroke: '#f4d78e', strokeWidth: 2 }}
                activeDot={{ r: 5, fill: '#f4d78e' }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
