import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Brain, Calculator, Layers, MessageSquareText, Play, Sparkles, TrendingUp } from 'lucide-react';
import { apiUrl } from '../utils/network.ts';
import { AiExplainPanel } from './AiExplainPanel.tsx';
import { ComboAnalysisPanel } from './ComboAnalysisPanel.tsx';
import { LabSummaryHeader } from './LabSummaryHeader.tsx';
import { SameTwoCalcPanel } from './SameTwoCalcPanel.tsx';

interface StrategyLabViewProps {
  onBack: () => void;
  onWeightsUpdated?: (weights: any) => void;
}

interface StrategyRow {
  id?: number;
  generation: number;
  win_rate?: number;
  overall_win_rate?: number;
  avg_points: number;
  avg_rating_delta: number;
  nap_win_rate?: number;
  ally_win_rate?: number;
  all_take_loss_rate?: number;
  avg_bid_gap?: number;
  same_two_success_rate?: number;
  discard_ev_gain?: number;
}

type InsightItem = string | { title?: string; detail?: string };
type LabDepartmentId = 'same-two' | 'combo' | 'explain' | 'evolution';

const LAB_DEPARTMENTS: Array<{
  id: LabDepartmentId;
  label: string;
  subtitle: string;
}> = [
  { id: 'same-two', label: '同2確率', subtitle: '同2成立・スート確率計算' },
  { id: 'combo', label: 'コンボ分析', subtitle: 'スート枚数・相手落ち判定' },
  { id: 'explain', label: 'AI思考解説', subtitle: 'リード・展開指針の診断' },
  { id: 'evolution', label: '自己対戦・進化', subtitle: 'バッチ学習・戦績・傾向' },
];

export function StrategyLabView({ onBack, onWeightsUpdated }: StrategyLabViewProps) {
  const [activeDept, setActiveDept] = useState<LabDepartmentId>('same-two');
  const [strategies, setStrategies] = useState<StrategyRow[]>([]);
  const [insights, setInsights] = useState<InsightItem[]>([]);
  const [hallCount, setHallCount] = useState(0);
  const [experience, setExperience] = useState<{
    stateCount: number;
    tacticCount: number;
    bidTacticCount: number;
    sameTwoEvents: Array<Record<string, any>>;
  } | null>(null);
  const [discardMetrics, setDiscardMetrics] = useState<Array<Record<string, any>>>([]);
  const [matchCount, setMatchCount] = useState(2);
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const fetchAll = useCallback(async () => {
    try {
      setFetchError(null);
      const [sRes, iRes, eRes, dRes] = await Promise.all([
        fetch(apiUrl('/api/ai/strategies')),
        fetch(apiUrl('/api/ai/insights')),
        fetch(apiUrl('/api/ai/experience')),
        fetch(apiUrl('/api/ai/discard-metrics')),
      ]);
      if (!sRes.ok && !iRes.ok && !eRes.ok && !dRes.ok) {
        setFetchError('AI学習データの取得に失敗しました（バックエンド接続またはDB状態を確認してください）');
      }
      if (sRes.ok) {
        const sData = await sRes.json();
        setStrategies(Array.isArray(sData.strategies) ? sData.strategies : []);
      }
      if (iRes.ok) {
        const iData = await iRes.json();
        setInsights(Array.isArray(iData.insights) ? iData.insights : []);
        setHallCount(Number(iData.hallOfFameCount) || 0);
      }
      if (eRes.ok) {
        const eData = await eRes.json();
        setExperience(eData);
      }
      if (dRes.ok) {
        const dData = await dRes.json();
        setDiscardMetrics(Array.isArray(dData.metrics) ? dData.metrics : []);
      }
    } catch (e) {
      setFetchError(`AI学習データの通信エラー: ${(e as Error).message || '接続できません'}`);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const handleRunSelfPlay = async () => {
    if (running) return;
    setRunning(true);
    setStatusMsg('実行中...');
    try {
      const r = await fetch(apiUrl('/api/ai/run-selfplay'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ matches: matchCount }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || '実行に失敗しました');
      setStatusMsg('完了');
      if (data.bestWeights && onWeightsUpdated) {
        onWeightsUpdated(data.bestWeights);
      }
      await fetchAll();
    } catch (e) {
      setStatusMsg(`エラー: ${(e as Error).message}`);
    } finally {
      setRunning(false);
    }
  };

  const renderDeptIcon = (id: LabDepartmentId, active: boolean) => {
    const cls = `w-4 h-4 shrink-0 ${active ? 'text-[#0c2019]' : 'text-[#83e3b4]'}`;
    if (id === 'same-two') return <Calculator className={cls} />;
    if (id === 'combo') return <Layers className={cls} />;
    if (id === 'explain') return <MessageSquareText className={cls} />;
    return <Brain className={cls} />;
  };

  const activeMeta = LAB_DEPARTMENTS.find(d => d.id === activeDept) || LAB_DEPARTMENTS[0];

  return (
    <div className="min-h-[100dvh] pt-[calc(1.5rem+var(--safe-top))] pb-[calc(1.5rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:pl-[calc(2rem+var(--safe-left))] sm:pr-[calc(2rem+var(--safe-right))] max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-4 mb-5">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] flex items-center gap-1.5 text-sm text-[#cbd8d1] hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          ロビーへ戻る
        </button>
        <span className="font-mono-num text-xs text-[#e1bc70]">殿堂入り戦略: {hallCount}</span>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-5">
        <div>
          <h1 className="font-display text-3xl sm:text-4xl font-bold text-white">AI戦略ラボ</h1>
          <p className="text-xs text-[#9cb0a5] mt-1">{activeMeta.subtitle}</p>
        </div>
      </div>

      {/* Department Navigation Tabs */}
      <nav
        role="tablist"
        aria-label="AI戦略ラボ 部門一覧"
        className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-6"
      >
        {LAB_DEPARTMENTS.map(dept => {
          const active = activeDept === dept.id;
          return (
            <button
              key={dept.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`lab-panel-${dept.id}`}
              data-testid={`lab-tab-${dept.id}`}
              onClick={() => setActiveDept(dept.id)}
              className={`min-h-[48px] px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center gap-2.5 ${
                active
                  ? 'border-[#f4d78e] bg-[#e1bc70] text-[#0c2019] shadow-lg'
                  : 'border-white/12 bg-[#0b231c] text-[#dbe6df] hover:border-[#e1bc70]/45 hover:bg-[#0f2d24]'
              }`}
            >
              {renderDeptIcon(dept.id, active)}
              <div className="min-w-0">
                <div className={`text-xs sm:text-sm font-bold leading-tight truncate ${active ? 'text-[#0c2019]' : 'text-white'}`}>
                  {dept.label}
                </div>
                <div className={`text-[10px] leading-tight mt-0.5 truncate ${active ? 'text-[#1c382c]' : 'text-[#8ea59a]'}`}>
                  {dept.subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </nav>

      {/* Department Page Content */}
      <div role="tabpanel" id={`lab-panel-${activeDept}`} data-testid={`lab-panel-${activeDept}`}>
        {activeDept === 'same-two' && <SameTwoCalcPanel />}

        {activeDept === 'combo' && <ComboAnalysisPanel />}

        {activeDept === 'explain' && <AiExplainPanel />}

        {activeDept === 'evolution' && (
          <div className="space-y-5">
            {fetchError && (
              <div
                role="alert"
                className="p-3 rounded-lg border border-[#f87171]/40 bg-[#2a1215] text-xs text-[#fca5a5]"
              >
                {fetchError}
              </div>
            )}

            <LabSummaryHeader
              testIdPrefix="evolution-summary"
              whatLabel="自己対戦バッチ学習・戦略評価"
              whatText="AI同士の10局マッチを連続実行し、評価重みの勝率・平均点数・レート増減（R）と捨て札EV傾向を記録・比較します。"
              resultHeadline={
                strategies.length > 0
                  ? `上位戦略 ${strategies.length}件（最高勝率 ${(Math.max(...strategies.map(s => Number(s.win_rate ?? s.overall_win_rate ?? 0))) * 100).toFixed(1)}%）`
                  : '自己対戦データ待機中（未実行）'
              }
              resultTone={strategies.length > 0 ? 'good' : 'neutral'}
              resultDetail={
                strategies.length > 0
                  ? `最上位 Gen ${strategies[0].generation}（勝率 ${(Number(strategies[0].win_rate ?? strategies[0].overall_win_rate ?? 0) * 100).toFixed(1)}%） · 平均 ${
                      strategies[0].avg_rating_delta >= 0 ? '+' : ''
                    }${Number(strategies[0].avg_rating_delta).toFixed(2)} R · 殿堂入り ${hallCount}件`
                  : '「実行」ボタンから自己対戦を実行すると、盤面キャッシュと上位戦略が記録されます。'
              }
              premiseItems={[
                { label: 'バッチ設定', value: `${matchCount}マッチ (${matchCount * 10}局)` },
                { label: '盤面キャッシュ', value: `${experience?.stateCount ?? 0}件` },
                {
                  label: 'プレイ / 競り戦術',
                  value: `${experience?.tacticCount ?? 0} / ${experience?.bidTacticCount ?? 0}`,
                },
                { label: '殿堂入り戦略', value: `${hallCount}件` },
              ]}
            />

            {/* Self-Play Batch Runner */}
            <section className="p-4 sm:p-5 rounded-xl border border-[#e1bc70]/35 bg-[#0d2720] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Brain className="w-4 h-4 text-[#83e3b4]" />
                  自己対戦
                </h2>
                {statusMsg && <p className="text-xs text-[#f4d78e] mt-1">{statusMsg}</p>}
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
                <select
                  value={matchCount}
                  onChange={e => setMatchCount(Number(e.target.value))}
                  aria-label="対戦数"
                  className="min-h-[44px] flex-1 sm:flex-initial px-3 py-2 rounded-lg border border-white/15 bg-[#081a15] text-sm sm:text-xs text-white"
                >
                  <option value={1}>1マッチ (10局)</option>
                  <option value={2}>2マッチ (20局)</option>
                  <option value={3}>3マッチ (30局)</option>
                  <option value={5}>5マッチ (50局)</option>
                </select>
                <button
                  type="button"
                  disabled={running}
                  onClick={handleRunSelfPlay}
                  className="min-h-[44px] flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-45 text-[#0c2019] font-bold text-xs whitespace-nowrap cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  {running ? '実行中...' : '実行'}
                </button>
              </div>
            </section>

            {/* Experience Cache Counters */}
            <div className="grid grid-cols-3 gap-3">
              <div className="p-3.5 sm:p-4 rounded-xl border border-white/10 bg-[#0b231c]">
                <div className="text-xs text-[#9cb0a5]">盤面キャッシュ</div>
                <div className="font-mono-num text-2xl font-bold text-white mt-1">
                  {experience?.stateCount ?? 0}
                </div>
              </div>
              <div className="p-3.5 sm:p-4 rounded-xl border border-white/10 bg-[#0b231c]">
                <div className="text-xs text-[#9cb0a5]">プレイ戦術</div>
                <div className="font-mono-num text-2xl font-bold text-[#83e3b4] mt-1">
                  {experience?.tacticCount ?? 0}
                </div>
              </div>
              <div className="p-3.5 sm:p-4 rounded-xl border border-white/10 bg-[#0b231c]">
                <div className="text-xs text-[#9cb0a5]">競り戦術</div>
                <div className="font-mono-num text-2xl font-bold text-[#f4d78e] mt-1">
                  {experience?.bidTacticCount ?? 0}
                </div>
              </div>
            </div>

            {/* Insights & Top Strategies */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="p-5 rounded-xl border border-white/10 bg-[#0b231c]">
                <h2 className="text-sm font-bold text-white flex items-center gap-2 mb-3">
                  <Sparkles className="w-4 h-4 text-[#e1bc70]" />
                  傾向
                </h2>
                {insights.length === 0 ? (
                  <p className="text-xs text-[#879d92] py-6">データなし</p>
                ) : (
                  <ul className="space-y-2 text-xs text-[#d6e3dc]">
                    {insights.map((ins, i) => (
                      <li key={i} className="p-2.5 rounded-lg bg-[#081a15] border border-white/5 leading-relaxed">
                        {typeof ins === 'string' ? (
                          ins
                        ) : (
                          <>
                            {ins?.title && <div className="font-bold text-[#f4d78e] mb-0.5">{ins.title}</div>}
                            {ins?.detail && <div className="text-[#d6e3dc]">{ins.detail}</div>}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {discardMetrics.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-white/10">
                    <div className="text-xs font-bold text-[#b5c7bd] mb-2">捨て札メトリクス</div>
                    <div className="space-y-1 text-[11px] font-mono-num text-[#9eb2a7]">
                      {discardMetrics.slice(-5).reverse().map((m, i) => (
                        <div key={i} className="flex justify-between py-1 border-b border-white/5">
                          <span>{m.type || m.discardType || 'kitty'} ({m.trump || '-'})</span>
                          <span className="text-[#83e3b4]">EV {Number(m.ev ?? m.evGain ?? 0).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <section className="p-5 rounded-xl border border-white/10 bg-[#0b231c]">
                <h2 className="text-sm font-bold text-white flex items-center gap-2 mb-3">
                  <TrendingUp className="w-4 h-4 text-[#83e3b4]" />
                  上位戦略
                </h2>
                {strategies.length === 0 ? (
                  <p className="text-xs text-[#879d92] py-6">データなし</p>
                ) : (
                  <div className="space-y-1.5 max-h-80 overflow-y-auto emerald-scroll">
                    {strategies.slice(0, 12).map((s, idx) => (
                      <div key={s.id ?? idx} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#081a15] text-xs">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono-num font-bold text-[#e1bc70]">#{idx + 1}</span>
                          <span className="text-white font-semibold">Gen {s.generation}</span>
                          <span className="font-mono-num text-[#9ab0a4]">
                            勝率 {(Number(s.win_rate ?? s.overall_win_rate ?? 0) * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="font-mono-num font-bold text-[#83e3b4]">
                          {s.avg_rating_delta >= 0 ? `+${Number(s.avg_rating_delta).toFixed(2)}` : Number(s.avg_rating_delta).toFixed(2)} R
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
