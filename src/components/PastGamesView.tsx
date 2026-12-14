import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Download, History, Sparkles, Upload } from 'lucide-react';
import type { PastGameRecord, RoleKey } from '../types/app.ts';
import { cardById, selectCareerEliteTrophies, selectCareerPeakTrophy, sortHand } from '../game/constants.ts';
import { parseImportedPastGamesJson } from '../utils/durableStorage.ts';
import { MAX_DETAILED_PAST_GAMES, MAX_PAST_GAMES } from '../utils/profileHelpers.ts';
import {
  MODE_LABELS,
  ROLE_LABELS,
  ROLE_ORDER,
  buildMatchTrendData,
  computeAggregateStats,
  computeMatchStats,
} from '../game/stats.ts';
import {
  loadCachedAnalyses,
  saveCachedAnalysis,
  type GameAnalysisReport,
} from '../game/game-analysis.ts';
import { apiUrl } from '../utils/network.ts';
import { PlayingCard } from './PlayingCard.tsx';
import { MatchAnalysisPanel } from './MatchAnalysisPanel.tsx';
import {
  PerformanceTrendChart,
  PlacementDistributionChart,
  type TrendMetricMode,
} from './PastGamesCharts.tsx';
import salonBackdrop from '../assets/images/title_salon_backdrop_1795258754146.jpg';

interface PastGamesViewProps {
  games: PastGameRecord[];
  onBack: () => void;
  onImportGames?: (games: PastGameRecord[]) => void;
}

type ModeFilter = 'all' | 'ranked' | 'friend' | 'com';

const MODE_FILTERS: Array<{ id: ModeFilter; label: string }> = [
  { id: 'all', label: 'すべて' },
  { id: 'ranked', label: 'レート戦' },
  { id: 'friend', label: '友人戦' },
  { id: 'com', label: 'COM戦' },
];

const ROLE_ACCENT: Record<RoleKey, { text: string; bar: string }> = {
  napoleon: { text: 'text-[#f4d78e]', bar: 'bg-[#e1bc70]' },
  deputy: { text: 'text-[#83e3b4]', bar: 'bg-[#5ede97]' },
  alliance: { text: 'text-[#9ec5ff]', bar: 'bg-[#74a9ff]' },
};

function formatRate(rate: number | null): string {
  return rate === null ? '—' : `${rate.toFixed(1)}%`;
}

function formatSigned(val: number | null, suffix = ''): string {
  if (val === null) return '—';
  const rounded = Math.round(val * 10) / 10;
  const display = Object.is(rounded, -0) ? 0 : rounded;
  const sign = display > 0 ? '+' : '';
  return `${sign}${display}${suffix}`;
}

export function PastGamesView({ games, onBack, onImportGames }: PastGamesViewProps) {
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [trendMetric, setTrendMetric] = useState<TrendMetricMode>('rating');
  const [bgFailed, setBgFailed] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(() =>
    games[0] ? { [games[0].id]: true } : {},
  );
  const [analyses, setAnalyses] = useState<Record<string, GameAnalysisReport>>(() => loadCachedAnalyses());
  const [analyzingIds, setAnalyzingIds] = useState<Record<string, boolean>>({});
  const [analysisErrors, setAnalysisErrors] = useState<Record<string, string | null>>({});
  const [importError, setImportError] = useState<string | null>(null);
  const [eliteCategory, setEliteCategory] = useState<'all' | 'bid20' | 'solo15'>('all');
  const [eliteSort, setEliteSort] = useState<'recent' | 'axis'>('recent');
  const [showAllElites, setShowAllElites] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const modeCounts = useMemo(() => {
    const counts: Record<ModeFilter, number> = { all: games.length, ranked: 0, friend: 0, com: 0 };
    for (const g of games) {
      if (g.mode === 'ranked') counts.ranked += 1;
      else if (g.mode === 'friend') counts.friend += 1;
      else counts.com += 1;
    }
    return counts;
  }, [games]);

  const filteredGames = useMemo(
    () => (modeFilter === 'all' ? games : games.filter(g => g.mode === modeFilter)),
    [games, modeFilter],
  );

  const aggregate = useMemo(() => computeAggregateStats(filteredGames), [filteredGames]);
  const trendData = useMemo(() => buildMatchTrendData(filteredGames), [filteredGames]);
  const careerPeakTrophy = useMemo(() => selectCareerPeakTrophy(games), [games]);
  const allEliteTrophies = useMemo(
    () => selectCareerEliteTrophies(games, { sortBy: eliteSort, category: 'all' }),
    [games, eliteSort],
  );
  const eliteTrophies = useMemo(
    () => selectCareerEliteTrophies(filteredGames, { sortBy: eliteSort, category: eliteCategory }),
    [filteredGames, eliteSort, eliteCategory],
  );
  const visibleEliteTrophies = useMemo(
    () => (showAllElites ? eliteTrophies : eliteTrophies.slice(0, 12)),
    [eliteTrophies, showAllElites],
  );
  const detailedMatchList = useMemo(
    () =>
      filteredGames
        .slice(0, MAX_DETAILED_PAST_GAMES)
        .map(game => ({ game, stats: computeMatchStats(game) })),
    [filteredGames],
  );

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAnalyzeGame = async (game: PastGameRecord, forceRefresh = false) => {
    setExpandedIds(prev => ({ ...prev, [game.id]: true }));
    if (!forceRefresh && analyses[game.id]) {
      return;
    }
    if (analyzingIds[game.id]) return;

    setAnalyzingIds(prev => ({ ...prev, [game.id]: true }));
    setAnalysisErrors(prev => ({ ...prev, [game.id]: null }));

    try {
      const resp = await fetch(apiUrl('/api/ai/analyze-game'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ game }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.analysis) {
        throw new Error(data?.error || 'AI分析に失敗しました。時間をおいて再試行してください。');
      }
      const report = data.analysis as GameAnalysisReport;
      saveCachedAnalysis(game.id, report);
      setAnalyses(prev => ({ ...prev, [game.id]: report }));
    } catch (err) {
      const msg = err instanceof Error && err.message
        ? err.message
        : 'AI分析の通信に失敗しました。接続を確認して再試行してください。';
      setAnalysisErrors(prev => ({ ...prev, [game.id]: msg }));
    } finally {
      setAnalyzingIds(prev => ({ ...prev, [game.id]: false }));
    }
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(filteredGames, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `napoleon-past-games-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFileChange = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || !onImportGames) return;
    setImportError(null);
    try {
      const text = await file.text();
      const parsed = parseImportedPastGamesJson(text);
      if (parsed.error || parsed.games.length === 0) {
        setImportError(parsed.error || '読み込める対局履歴が見つかりませんでした。');
        return;
      }
      onImportGames(parsed.games);
    } catch {
      setImportError('JSONファイルの読み込みに失敗しました。');
    }
  };

  const nap = aggregate.napoleonAnalysis;

  return (
    <div className="relative min-h-[100dvh] overflow-x-hidden">
      {/* Ambient salon backdrop */}
      <div className="fixed inset-0 -z-10 pointer-events-none">
        {!bgFailed && (
          <img
            src={salonBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="w-full h-full object-cover opacity-25 scale-105"
          />
        )}
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse at 50% 15%, rgba(14, 44, 36, 0.78) 0%, rgba(6, 19, 15, 0.95) 68%, rgba(4, 12, 10, 0.99) 100%)',
          }}
        />
      </div>

      {/* Top HUD bar */}
      <header className="sticky top-0 z-20 border-b border-[#e1bc70]/15 bg-[#061511]/85 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-3 sm:px-8 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[44px] inline-flex items-center gap-1.5 sm:gap-2 text-xs sm:text-sm font-bold text-[#d2e0d9] hover:text-[#f4d78e] transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            ロビーへ戻る
          </button>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {onImportGames && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  aria-label="JSONバックアップを読み込む"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl border border-white/20 bg-[#0d2720]/90 hover:border-[#e1bc70]/50 text-[11px] sm:text-xs font-bold text-[#d2e0d9] hover:text-[#f4d78e] whitespace-nowrap transition-colors"
                >
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                  JSON読み込み
                </button>
              </>
            )}
            {games.length > 0 && (
              <button
                type="button"
                onClick={handleExport}
                className="min-h-[40px] inline-flex items-center gap-1 sm:gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-xl border border-[#e1bc70]/30 bg-[#0d2720]/90 hover:border-[#e1bc70]/60 text-[11px] sm:text-xs font-bold text-[#f4d78e] whitespace-nowrap transition-colors"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                JSON書き出し
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="px-4 sm:px-8 py-7 max-w-5xl mx-auto">
        {importError && (
          <div
            role="alert"
            className="mb-4 px-4 py-2.5 rounded-xl border border-[#ff8b7b]/40 bg-[#3a1612]/90 text-xs font-semibold text-[#ffb4a8]"
          >
            {importError}
          </div>
        )}
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">
            戦績・対局履歴
          </h1>

          {games.length > 0 && (
            <div
              role="group"
              aria-label="モード絞り込み"
              className="inline-flex rounded-xl border border-[#e1bc70]/25 bg-[#071713]/90 p-1 gap-0.5"
            >
              {MODE_FILTERS.map(tab => {
                const active = modeFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setModeFilter(tab.id)}
                    aria-pressed={active}
                    className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-[#e1bc70] text-[#0c2019] shadow-sm'
                        : 'text-[#a5bab0] hover:text-white'
                    }`}
                  >
                    {tab.label}
                    <span className={`ml-1 font-mono-num text-[10px] ${active ? 'text-[#0c2019]/75' : 'text-[#738a7e]'}`}>
                      {modeCounts[tab.id]}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Personal Best Peak Declaration Winning Hand (All Modes Combined) */}
        <section
          aria-label="最高成功宣言の手札"
          data-testid="career-peak-trophy-panel"
          className="game-panel-surface mb-6 p-5 sm:p-6 rounded-2xl border border-[#e1bc70]/35 space-y-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm sm:text-base font-bold text-[#f4d78e]">最高成功宣言の手札</h2>
            <span className="text-[11px] text-[#8fa59a]">全モード通算（自己ベスト）</span>
          </div>

          {!careerPeakTrophy ? (
            <p className="text-xs text-[#9eb2a7]">
              ナポレオンで立ち成功した記録がまだありません（本機能導入後の対局から記録されます）。
            </p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div className="flex items-baseline gap-3">
                  <span
                    data-testid="career-peak-trophy-label"
                    className="font-display text-3xl sm:text-4xl font-extrabold text-[#f4d78e] tracking-tight"
                  >
                    {careerPeakTrophy.label}
                  </span>
                  <span className="font-mono-num text-sm font-bold text-[#83e3b4]">
                    獲得 {careerPeakTrophy.points}点
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono-num text-[#cbd8d1]">
                  <span>
                    指名札：
                    <strong className="text-white">
                      {careerPeakTrophy.solo ? 'ひとり立ち' : (careerPeakTrophy.callCardId || '不明')}
                    </strong>
                  </span>
                  <span aria-hidden="true" className="text-[#5e776a]">·</span>
                  <span>達成日：{new Date(careerPeakTrophy.achievedAt).toLocaleDateString('ja-JP')}</span>
                  <span aria-hidden="true" className="text-[#5e776a]">·</span>
                  <span>モード：{careerPeakTrophy.mode ? (MODE_LABELS[careerPeakTrophy.mode] || 'COM戦') : '—'}</span>
                  <span aria-hidden="true" className="text-[#5e776a]">·</span>
                  <span>第{careerPeakTrophy.round}局</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                {sortHand(careerPeakTrophy.hand.map(cardById)).map(card => (
                  <PlayingCard key={card.id} card={card} size="sm" />
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Winning Hands Gallery: Declaration 20 or Solo 15+ */}
        <section
          aria-label="達成手札一覧（宣言20・ひとり立ち15以上）"
          data-testid="career-elite-trophies-panel"
          className="game-panel-surface mb-6 p-5 sm:p-6 rounded-2xl border border-[#e1bc70]/30 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold text-[#f4d78e]">
                  達成手札一覧（宣言20・ひとり立ち15以上）
                </h2>
                <span
                  data-testid="career-elite-trophies-count"
                  className="font-mono-num text-xs font-bold text-[#83e3b4]"
                >
                  {eliteTrophies.length}件
                </span>
              </div>
              <p className="text-[11px] text-[#8fa59a] mt-0.5">
                ナポレオンで勝利した宣言数20、またはひとり立ち15以上の10枚手札を記録順・宣言順に閲覧できます
              </p>
            </div>

            {allEliteTrophies.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="手札条件絞り込み"
                  className="inline-flex rounded-lg border border-white/12 bg-[#071713]/90 p-0.5 gap-0.5"
                >
                  {(
                    [
                      { id: 'all', label: 'すべて' },
                      { id: 'bid20', label: '宣言20' },
                      { id: 'solo15', label: 'ひとり立ち15+' },
                    ] as const
                  ).map(opt => {
                    const active = eliteCategory === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setEliteCategory(opt.id);
                          setShowAllElites(false);
                        }}
                        aria-pressed={active}
                        className={`min-h-[32px] px-2.5 py-1 rounded-md text-[11px] font-bold whitespace-nowrap transition-colors ${
                          active
                            ? 'bg-[#e1bc70] text-[#0c2019]'
                            : 'text-[#a5bab0] hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  role="group"
                  aria-label="手札並び替え"
                  className="inline-flex rounded-lg border border-white/12 bg-[#071713]/90 p-0.5 gap-0.5"
                >
                  {(
                    [
                      { id: 'recent', label: '新しい順' },
                      { id: 'axis', label: '宣言上位順' },
                    ] as const
                  ).map(opt => {
                    const active = eliteSort === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEliteSort(opt.id)}
                        aria-pressed={active}
                        className={`min-h-[32px] px-2.5 py-1 rounded-md text-[11px] font-bold whitespace-nowrap transition-colors ${
                          active
                            ? 'bg-[#174637] text-[#83e3b4] border border-[#83e3b4]/35'
                            : 'text-[#a5bab0] hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {allEliteTrophies.length === 0 ? (
            <p className="text-xs text-[#9eb2a7]">
              宣言数20 または ひとり立ち15以上で立ち成功した記録がまだありません。達成するとここに手札が一覧で残ります。
            </p>
          ) : eliteTrophies.length === 0 ? (
            <p className="text-xs text-[#9eb2a7]">
              この絞り込み条件に一致する手札はありません（全モード合計では {allEliteTrophies.length}件 あります）。
            </p>
          ) : (
            <div className="space-y-3">
              {visibleEliteTrophies.map((entry, idx) => {
                const sortedCards = sortHand(entry.hand.map(cardById));
                const isBid20 = entry.declaration === 20;
                const isSolo15Plus = entry.solo && entry.declaration >= 15;
                return (
                  <article
                    key={`${entry.gameId ?? 'g'}-${entry.achievedAt}-${entry.round}-${entry.axisValue}-${idx}`}
                    data-testid={`elite-trophy-card-${idx}`}
                    className="p-3.5 sm:p-4 rounded-xl bg-[#071813]/90 border border-white/10 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-baseline gap-2.5">
                        <span className="font-display text-xl sm:text-2xl font-extrabold text-[#f4d78e] tracking-tight">
                          {entry.label}
                        </span>
                        <span className="font-mono-num text-xs font-bold text-[#83e3b4]">
                          獲得 {entry.points}点
                        </span>
                        {isBid20 && (
                          <span className="px-1.5 py-0.5 rounded border border-[#e1bc70]/45 bg-[#e1bc70]/12 text-[10px] font-bold text-[#f4d78e]">
                            宣言20
                          </span>
                        )}
                        {isSolo15Plus && (
                          <span className="px-1.5 py-0.5 rounded border border-[#83e3b4]/45 bg-[#83e3b4]/12 text-[10px] font-bold text-[#83e3b4]">
                            ひとり立ち15+
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] sm:text-xs font-mono-num text-[#cbd8d1]">
                        <span>
                          指名札：
                          <strong className="text-white">
                            {entry.solo ? 'ひとり立ち' : (entry.callCardId || '不明')}
                          </strong>
                        </span>
                        <span aria-hidden="true" className="text-[#5e776a]">·</span>
                        <span>{new Date(entry.achievedAt).toLocaleDateString('ja-JP')}</span>
                        <span aria-hidden="true" className="text-[#5e776a]">·</span>
                        <span>{entry.mode ? (MODE_LABELS[entry.mode] || 'COM戦') : '—'}</span>
                        <span aria-hidden="true" className="text-[#5e776a]">·</span>
                        <span>第{entry.round}局</span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      {sortedCards.map(card => (
                        <PlayingCard key={card.id} card={card} size="sm" />
                      ))}
                    </div>
                  </article>
                );
              })}

              {eliteTrophies.length > 12 && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllElites(prev => !prev)}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg border border-[#e1bc70]/35 bg-[#0a231c] hover:border-[#e1bc70]/70 text-xs font-bold text-[#f4d78e] transition-colors"
                  >
                    {showAllElites ? '折りたたむ（最新12件のみ表示）' : `すべて表示（残り ${eliteTrophies.length - 12}件）`}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {games.length === 0 ? (
          <div className="game-panel-surface p-12 rounded-2xl border border-[#e1bc70]/20 text-center">
            <History className="w-8 h-8 text-[#e1bc70]/60 mx-auto mb-3" />
            <p className="text-sm font-bold text-white">対局履歴はまだありません</p>
          </div>
        ) : filteredGames.length === 0 ? (
          <div className="game-panel-surface p-12 rounded-2xl border border-white/12 text-center">
            <p className="text-sm text-[#9cb0a5]">このモードの対局履歴はまだありません</p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Aggregate Career Analytics (Zero Duplication, No Rank Tiers) */}
            <section
              aria-label="通算戦績"
              className="game-panel-surface p-5 sm:p-6 rounded-2xl border border-[#e1bc70]/30 space-y-5"
            >
              {/* 1. Core KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-5 border-b border-white/10">
                <div>
                  <div className="text-[11px] text-[#8fa59a]">平均順位</div>
                  <div className="font-mono-num text-2xl sm:text-3xl font-bold text-white mt-0.5">
                    {aggregate.avgPlacement !== null ? `${aggregate.avgPlacement.toFixed(2)}位` : '—'}
                  </div>
                  <div className="font-mono-num text-[11px] text-[#9eb2a7] mt-0.5">
                    {aggregate.totalMatches}戦 · {aggregate.totalRounds}局
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#8fa59a]">1位率 / 連対率</div>
                  <div className="font-mono-num text-2xl sm:text-3xl font-bold text-[#f4d78e] mt-0.5">
                    {formatRate(aggregate.firstPlaceRate)}
                  </div>
                  <div className="font-mono-num text-[11px] text-[#9eb2a7] mt-0.5">
                    1-2位 {formatRate(aggregate.topTwoRate)}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#8fa59a]">ラス回避率</div>
                  <div className="font-mono-num text-2xl sm:text-3xl font-bold text-[#83e3b4] mt-0.5">
                    {formatRate(aggregate.avoidLastRate)}
                  </div>
                  <div className="font-mono-num text-[11px] text-[#9eb2a7] mt-0.5">
                    5位 {aggregate.totalMatches - aggregate.avoidLastCount}/{aggregate.totalMatches}戦
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[#8fa59a]">レート収支 / 平均点</div>
                  <div
                    className={`font-mono-num text-2xl sm:text-3xl font-bold mt-0.5 ${
                      aggregate.totalRatingDelta >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'
                    }`}
                  >
                    {formatSigned(aggregate.totalRatingDelta, ' R')}
                  </div>
                  <div className="font-mono-num text-[11px] text-[#9eb2a7] mt-0.5">
                    平均スコア {formatSigned(aggregate.avgMatchScore)}
                  </div>
                </div>
              </div>

              {/* 2. Role Performance (Single authoritative section) */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-xs font-bold text-[#d5e3dc]">役職別成績</h2>
                  <span className="font-mono-num text-[11px] text-[#8fa59a]">
                    全{aggregate.totalRounds}局 · 局勝率 {formatRate(aggregate.overallRoundWinRate)}
                    {aggregate.avgTricksPerRound !== null ? ` · 平均 ${aggregate.avgTricksPerRound}T/局` : ''}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {ROLE_ORDER.map(rk => {
                    const st = aggregate.roles[rk];
                    const accent = ROLE_ACCENT[rk];
                    return (
                      <div key={rk} className="p-3.5 rounded-xl bg-[#071813]/90 border border-white/8">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`text-xs font-bold ${accent.text}`}>{st.label}</span>
                          <span className="font-mono-num text-[11px] text-[#8fa59a]">
                            出場 {st.share.toFixed(0)}% ({st.games}局)
                          </span>
                        </div>
                        <div className="mt-1.5 flex items-baseline justify-between gap-2">
                          <span className="font-mono-num text-xl font-bold text-white">
                            {formatRate(st.winRate)}
                          </span>
                          <span className="font-mono-num text-[11px] text-[#9eb2a7]">
                            {st.games > 0 ? `${st.wins}勝 ${st.losses}敗` : '出場なし'}
                            {st.avgTricksWon !== null ? ` · ${st.avgTricksWon}T` : ''}
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full rounded-full bg-white/8 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${accent.bar}`}
                            style={{ width: `${st.winRate ?? 0}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3. Napoleon Calling & Bid-Height Precision */}
              <div className="pt-4 border-t border-white/10 space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-xs font-bold text-[#d5e3dc]">ナポレオン立ち分析（宣言数別の成功率）</h2>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono-num text-[11px] text-[#9eb2a7]">
                    <span>平均宣言 <strong className="text-[#f4d78e]">{nap.avgBid ?? '—'}</strong></span>
                    <span aria-hidden="true">·</span>
                    <span>平均獲得 <strong className="text-white">{nap.avgPoints !== null ? `${nap.avgPoints}点` : '—'}</strong></span>
                    <span aria-hidden="true">·</span>
                    <span>
                      平均達成差{' '}
                      <strong className={nap.avgMargin !== null && nap.avgMargin >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                        {formatSigned(nap.avgMargin, '点')}
                      </strong>
                    </span>
                    {nap.soloGames > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          ひとり立ち <strong className="text-white">{nap.soloWins}勝{nap.soloGames - nap.soloWins}敗</strong>
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {nap.callCount === 0 ? (
                  <div className="px-3 py-3 rounded-xl bg-[#071813]/90 border border-white/8 text-xs text-[#7f968a] text-center">
                    ナポレオンでの対局記録がまだありません
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {nap.byBidBucket.map(b => (
                      <div key={b.bucket} className="p-3 rounded-xl bg-[#071813]/90 border border-white/8">
                        <div className="flex items-baseline justify-between gap-1">
                          <span className="text-xs font-bold text-[#f4d78e]">{b.label}</span>
                          <span className="font-mono-num text-[10px] text-[#8fa59a]">{b.games}局</span>
                        </div>
                        <div className="font-mono-num text-lg font-bold text-white mt-1">
                          {formatRate(b.winRate)}
                        </div>
                        <div className="font-mono-num text-[10px] text-[#9eb2a7] mt-0.5">
                          {b.games > 0
                            ? `${b.wins}勝${b.losses}敗 · 平均${b.avgPoints}点`
                            : 'データなし'}
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/8 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#e1bc70] transition-all"
                            style={{ width: `${b.winRate ?? 0}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 4. Meaningful 2-Column Charts: Placement Distribution + Match Trend */}
              <div className="pt-4 border-t border-white/10 grid grid-cols-1 md:grid-cols-2 gap-4">
                <PlacementDistributionChart
                  data={aggregate.placements}
                  totalMatches={aggregate.totalMatches}
                />
                <PerformanceTrendChart
                  data={trendData}
                  metric={trendMetric}
                  onMetricChange={setTrendMetric}
                />
              </div>
            </section>

            {/* Individual Match History (Latest 3 Matches Detailed) */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-bold text-[#d5e3dc]">
                  直近の対局詳細（最新{detailedMatchList.length}件
                  {filteredGames.length > detailedMatchList.length ? ` / 通算${filteredGames.length}件中` : ''}）
                </h2>
                <span className="text-[11px] text-[#8fa59a]">
                  各局詳細は直近{MAX_DETAILED_PAST_GAMES}戦分 · 順位分布や平均順位は最大{MAX_PAST_GAMES.toLocaleString()}件を評価
                </span>
              </div>

              {detailedMatchList.map(({ game: g, stats }) => {
                const isExpanded = !!expandedIds[g.id];
                const playedRoles = ROLE_ORDER.filter(rk => stats.roles[rk].games > 0);
                const report = analyses[g.id] ?? null;
                const isAnalyzing = Boolean(analyzingIds[g.id]);
                const analysisError = analysisErrors[g.id] ?? null;
                return (
                  <article key={g.id} className="game-panel-surface p-4 sm:p-5 rounded-2xl border border-white/10">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                        <span className="font-mono-num font-bold text-[#f4d78e]">{g.myPlacement}位</span>
                        <span className="font-bold text-white">{MODE_LABELS[g.mode] || 'COM戦'}</span>
                        <span aria-hidden="true" className="text-[#5e776a]">·</span>
                        <span
                          className={`font-mono-num text-xs font-bold ${
                            g.ratingDelta >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'
                          }`}
                        >
                          {formatSigned(g.ratingDelta, ' R')}
                        </span>
                        <span aria-hidden="true" className="text-[#5e776a]">·</span>
                        <span className="font-mono-num text-xs text-[#9eb2a7]">
                          局勝率 {formatRate(stats.winRate)} ({stats.wins}勝{stats.losses}敗)
                        </span>
                        {report && (
                          <>
                            <span aria-hidden="true" className="text-[#5e776a]">·</span>
                            <span className="font-mono-num text-xs font-bold text-[#ffd978]">
                              AI {report.overallScore}点 ({report.grade})
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-num text-[11px] text-[#8ea398]">
                          {new Date(g.endedAt).toLocaleString('ja-JP')}
                        </span>
                        <button
                          type="button"
                          disabled={isAnalyzing}
                          data-testid={`analyze-game-btn-${g.id}`}
                          onClick={() => handleAnalyzeGame(g, false)}
                          className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-[#e1bc70]/50 bg-[#231d0f] hover:bg-[#312814] disabled:opacity-60 text-xs font-bold text-[#f4d78e] whitespace-nowrap transition-colors"
                        >
                          <Sparkles className={`w-3.5 h-3.5 ${isAnalyzing ? 'animate-pulse' : ''}`} />
                          {isAnalyzing ? '分析中…' : report ? 'AI分析を見る' : 'AI詳細分析'}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleExpand(g.id)}
                          aria-expanded={isExpanded}
                          aria-label={`${new Date(g.endedAt).toLocaleDateString('ja-JP')}の対局詳細を${isExpanded ? '閉じる' : '開く'}`}
                          className="min-h-[36px] inline-flex items-center gap-1 px-3 py-1 rounded-lg border border-white/15 bg-[#071813] hover:border-[#e1bc70]/50 text-xs font-bold text-[#e1bc70] whitespace-nowrap transition-colors"
                        >
                          各局詳細
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    {/* Final Seat Scores */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      {g.scores.map((sc, i) => (
                        <div
                          key={i}
                          className={`px-2.5 py-2 rounded-xl text-xs ${
                            i === g.mySeat
                              ? 'bg-[#153c30]/90 border border-[#e1bc70]/45'
                              : 'bg-[#071813]/90 border border-white/6'
                          }`}
                        >
                          <div className="truncate text-[#b5c7bd]">{g.playerNames[i] || `P${i}`}</div>
                          <div className="font-mono-num font-bold text-white mt-0.5">
                            {sc >= 0 ? `+${sc}` : sc}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Expanded Match Detail */}
                    {isExpanded && (
                      <div className="mt-4 pt-3.5 border-t border-white/10 space-y-4">
                        <MatchAnalysisPanel
                          report={report}
                          loading={isAnalyzing}
                          error={analysisError}
                          onAnalyze={force => handleAnalyzeGame(g, force)}
                        />

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono-num text-[#b5c7bd]">
                          {playedRoles.map(rk => (
                            <span key={rk}>
                              <span className={`font-sans font-bold ${ROLE_ACCENT[rk].text}`}>
                                {ROLE_LABELS[rk]}
                              </span>{' '}
                              {stats.roles[rk].wins}勝{stats.roles[rk].losses}敗
                            </span>
                          ))}
                          {stats.napoleonAvgBid !== null && (
                            <>
                              <span aria-hidden="true" className="text-[#5e776a]">·</span>
                              <span>平均宣言 {stats.napoleonAvgBid}</span>
                            </>
                          )}
                          {stats.hasTrickData && (
                            <>
                              <span aria-hidden="true" className="text-[#5e776a]">·</span>
                              <span>
                                獲得トリック {stats.totalTricksWon}
                                {stats.totalTricksPlayed > 0 ? `/${stats.totalTricksPlayed}T` : 'T'}
                                {stats.trickShare !== null ? ` (${stats.trickShare.toFixed(0)}%)` : ''}
                              </span>
                            </>
                          )}
                        </div>

                        {stats.roundRows.length > 0 && (
                          <div className="overflow-x-auto emerald-scroll rounded-xl border border-white/8 bg-[#071712]">
                            <table className="w-full text-xs font-mono-num text-left">
                              <thead className="text-[11px] text-[#8fa59a] border-b border-white/8">
                                <tr>
                                  <th className="py-2 px-3 font-semibold">局</th>
                                  <th className="py-2 px-2.5 font-semibold">宣言</th>
                                  <th className="py-2 px-2.5 font-semibold">役職</th>
                                  <th className="py-2 px-2.5 font-semibold">結果</th>
                                  <th className="py-2 px-2.5 font-semibold text-right">NAP点（宣言差）</th>
                                  <th className="py-2 px-3 font-semibold text-right">獲得T</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/5">
                                {stats.roundRows.map((row, idx) => {
                                  const isRed = row.suit === '♥' || row.suit === '♦';
                                  const marginStr = row.margin >= 0 ? `+${row.margin}` : `${row.margin}`;
                                  return (
                                    <tr key={`${row.round}-${idx}`}>
                                      <td className="py-2 px-3 text-[#b5c7bd]">R{row.round}</td>
                                      <td className="py-2 px-2.5 font-bold">
                                        <span className={isRed ? 'text-[#ff8f85]' : 'text-white'}>
                                          {row.num}{row.suit}{row.solo ? ' 独' : ''}
                                        </span>
                                      </td>
                                      <td className={`py-2 px-2.5 font-sans font-bold ${ROLE_ACCENT[row.myRole].text}`}>
                                        {ROLE_LABELS[row.myRole]}
                                      </td>
                                      <td className={`py-2 px-2.5 font-bold ${row.myWon ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}`}>
                                        {row.myWon ? '勝' : '負'}
                                      </td>
                                      <td className="py-2 px-2.5 text-right text-[#cbd8d1]">
                                        {row.points}点{' '}
                                        <span className={row.margin >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                                          ({marginStr})
                                        </span>
                                      </td>
                                      <td className="py-2 px-3 text-right text-white">
                                        {row.myTricksWon !== null
                                          ? `${row.myTricksWon}${row.totalTricks ? `/${row.totalTricks}` : ''}`
                                          : '—'}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
