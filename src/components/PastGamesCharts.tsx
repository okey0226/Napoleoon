import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { MatchTrendDatum, PlacementDatum } from '../game/stats.ts';

const PLACEMENT_COLORS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: '#e1bc70',
  2: '#5ede97',
  3: '#6ea795',
  4: '#547d70',
  5: '#e07a68',
};

interface PlacementDistributionChartProps {
  data: PlacementDatum[];
  totalMatches: number;
  height?: number;
}

export function PlacementDistributionChart({
  data,
  totalMatches,
  height = 200,
}: PlacementDistributionChartProps) {
  return (
    <div className="pt-1" data-testid="placement-distribution-chart">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <span className="text-xs font-bold text-[#c6d8ce]">順位分布（1位〜5位）</span>
        <span className="font-mono-num text-[11px] text-[#8fa59a]">計 {totalMatches}戦</span>
      </div>
      {totalMatches === 0 ? (
        <div className="h-[170px] flex items-center justify-center text-xs text-[#7f968a] border border-white/8 rounded-lg bg-[#081a15]">
          対局データなし
        </div>
      ) : (
        <div className="p-2.5 rounded-lg bg-[#081a15] border border-white/8" style={{ width: '100%', height }}>
          <ResponsiveContainer width="100%" height={height - 20}>
            <BarChart data={data} margin={{ top: 10, right: 8, left: -24, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: '#c6d8ce', fontSize: 11, fontWeight: 600 }}
                axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: '#8fa59a', fontSize: 10 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                content={({ active, payload }) => {
                  if (!active || !payload || !payload.length) return null;
                  const row = payload[0]?.payload as PlacementDatum | undefined;
                  if (!row) return null;
                  return (
                    <div className="px-2.5 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#061813]/95 text-[11px] font-mono-num shadow-xl">
                      <div className="font-sans font-bold text-[#f4d78e]">{row.label}</div>
                      <div className="text-white mt-0.5">
                        <strong>{row.count}回</strong> ({row.rate.toFixed(1)}%)
                      </div>
                    </div>
                  );
                }}
              />
              <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={38} isAnimationActive={false}>
                {data.map(entry => (
                  <Cell key={entry.placement} fill={PLACEMENT_COLORS[entry.placement]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export type TrendMetricMode = 'rating' | 'score';

interface PerformanceTrendChartProps {
  data: MatchTrendDatum[];
  metric: TrendMetricMode;
  onMetricChange: (m: TrendMetricMode) => void;
  height?: number;
}

export function PerformanceTrendChart({
  data,
  metric,
  onMetricChange,
  height = 200,
}: PerformanceTrendChartProps) {
  return (
    <div className="pt-1" data-testid="performance-trend-chart">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-bold text-[#c6d8ce]">対局推移</span>
        <div className="inline-flex rounded-md border border-white/12 bg-[#081a15] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onMetricChange('rating')}
            aria-pressed={metric === 'rating'}
            className={`px-2 py-0.5 rounded font-bold whitespace-nowrap transition-colors ${
              metric === 'rating'
                ? 'bg-[#e1bc70] text-[#0c2019]'
                : 'text-[#9eb5a9] hover:text-white'
            }`}
          >
            累積レート
          </button>
          <button
            type="button"
            onClick={() => onMetricChange('score')}
            aria-pressed={metric === 'score'}
            className={`px-2 py-0.5 rounded font-bold whitespace-nowrap transition-colors ${
              metric === 'score'
                ? 'bg-[#e1bc70] text-[#0c2019]'
                : 'text-[#9eb5a9] hover:text-white'
            }`}
          >
            最終スコア
          </button>
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-[170px] flex items-center justify-center text-xs text-[#7f968a] border border-white/8 rounded-lg bg-[#081a15]">
          対局データなし
        </div>
      ) : (
        <div className="p-2.5 rounded-lg bg-[#081a15] border border-white/8" style={{ width: '100%', height }}>
          <ResponsiveContainer width="100%" height={height - 20}>
            {metric === 'rating' ? (
              <AreaChart data={data} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id="napRatingTrendFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#e1bc70" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#e1bc70" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" vertical={false} />
                <XAxis
                  dataKey="label"
                  minTickGap={28}
                  tick={{ fill: '#b8cbc0', fontSize: 10 }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: '#8fa59a', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.2)" strokeDasharray="3 3" />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const row = payload[0]?.payload as MatchTrendDatum | undefined;
                    if (!row) return null;
                    return (
                      <div className="px-2.5 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#061813]/95 text-[11px] font-mono-num shadow-xl space-y-0.5">
                        <div className="font-sans font-bold text-[#f4d78e]">
                          {row.label} · {row.modeLabel} ({row.placement}位)
                        </div>
                        <div className="text-white">
                          累積収支:{' '}
                          <strong className={row.cumRatingDelta >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                            {row.cumRatingDelta >= 0 ? `+${row.cumRatingDelta}` : row.cumRatingDelta} R
                          </strong>
                        </div>
                        <div className="text-[#9eb5a9]">
                          この対局: {row.ratingDelta >= 0 ? `+${row.ratingDelta}` : row.ratingDelta} R
                        </div>
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="cumRatingDelta"
                  stroke="#e1bc70"
                  strokeWidth={2}
                  fill="url(#napRatingTrendFill)"
                  dot={data.length <= 60 ? { r: 3, fill: '#f4d78e', stroke: '#081a15', strokeWidth: 1.5 } : false}
                  activeDot={{ r: 5, fill: '#f4d78e' }}
                  isAnimationActive={false}
                />
              </AreaChart>
            ) : (
              <BarChart data={data} margin={{ top: 10, right: 10, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.07)" vertical={false} />
                <XAxis
                  dataKey="label"
                  minTickGap={28}
                  tick={{ fill: '#b8cbc0', fontSize: 10 }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.12)' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: '#8fa59a', fontSize: 10 }}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine y={0} stroke="rgba(255,255,255,0.22)" />
                <Tooltip
                  cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                  content={({ active, payload }) => {
                    if (!active || !payload || !payload.length) return null;
                    const row = payload[0]?.payload as MatchTrendDatum | undefined;
                    if (!row) return null;
                    return (
                      <div className="px-2.5 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#061813]/95 text-[11px] font-mono-num shadow-xl space-y-0.5">
                        <div className="font-sans font-bold text-[#f4d78e]">
                          {row.label} · {row.modeLabel} ({row.placement}位)
                        </div>
                        <div className="text-white">
                          最終スコア:{' '}
                          <strong className={row.myScore >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                            {row.myScore >= 0 ? `+${row.myScore}` : row.myScore}
                          </strong>
                        </div>
                        {row.roundWinRate !== null && (
                          <div className="text-[#9eb5a9]">局勝率: {row.roundWinRate.toFixed(1)}%</div>
                        )}
                      </div>
                    );
                  }}
                />
                <Bar dataKey="myScore" radius={[3, 3, 0, 0]} maxBarSize={30} isAnimationActive={false}>
                  {data.map(entry => (
                    <Cell
                      key={entry.index}
                      fill={entry.myScore >= 0 ? '#5ede97' : '#e07a68'}
                    />
                  ))}
                </Bar>
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
