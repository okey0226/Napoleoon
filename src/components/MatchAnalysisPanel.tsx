import { AlertTriangle, Award, CheckCircle2, Compass, RefreshCw, Sparkles } from 'lucide-react';
import type {
  AnalysisGrade,
  GameAnalysisReport,
  MistakeSeverity,
  RoundVerdict,
} from '../game/game-analysis.ts';

interface MatchAnalysisPanelProps {
  report: GameAnalysisReport | null;
  loading: boolean;
  error: string | null;
  onAnalyze: (forceRefresh?: boolean) => void;
}

const SUBSCORE_META: Array<{ key: keyof GameAnalysisReport['subScores']; label: string }> = [
  { key: 'bidding', label: '立ち精度' },
  { key: 'napoleonPlay', label: 'ナポレオン運用' },
  { key: 'deputyPlay', label: '副官連携' },
  { key: 'allianceDefense', label: '連合軍守備' },
  { key: 'riskManagement', label: 'リスク管理' },
];

const SEVERITY_META: Record<MistakeSeverity, { label: string; badgeClass: string; borderClass: string }> = {
  critical: {
    label: '致命的ミス',
    badgeClass: 'bg-[#461816] text-[#ff9b93] border-[#ff8a80]/45',
    borderClass: 'border-[#ff8a80]/35',
  },
  major: {
    label: '重要ミス',
    badgeClass: 'bg-[#3c2d12] text-[#f6d687] border-[#e1bc70]/45',
    borderClass: 'border-[#e1bc70]/30',
  },
  minor: {
    label: '改善点',
    badgeClass: 'bg-[#122a40] text-[#9ec5ff] border-[#74a9ff]/35',
    borderClass: 'border-[#74a9ff]/25',
  },
};

const VERDICT_META: Record<RoundVerdict, { label: string; className: string }> = {
  excellent: { label: '好手', className: 'text-[#83e3b4] bg-[#10382a] border-[#5ede97]/35' },
  good: { label: '良', className: 'text-[#d5e5dd] bg-[#112a22] border-white/15' },
  mistake: { label: 'ミス', className: 'text-[#f4d78e] bg-[#362810] border-[#e1bc70]/35' },
  blunder: { label: '痛恨', className: 'text-[#ff9e82] bg-[#3f1916] border-[#ff8a80]/40' },
};

function gradeAccent(grade: AnalysisGrade): string {
  if (grade === 'S' || grade === 'A+') return 'text-[#ffd978] border-[#e1bc70]/60 bg-[#2e240e]';
  if (grade === 'A' || grade === 'B+') return 'text-[#83e3b4] border-[#5ede97]/45 bg-[#0e3024]';
  if (grade === 'B' || grade === 'C+') return 'text-[#9ec5ff] border-[#74a9ff]/40 bg-[#10253a]';
  return 'text-[#ff9e82] border-[#ff8a80]/45 bg-[#361715]';
}

function scoreBarColor(score: number): string {
  if (score >= 80) return 'bg-[#5ede97]';
  if (score >= 65) return 'bg-[#e1bc70]';
  if (score >= 50) return 'bg-[#74a9ff]';
  return 'bg-[#ff8a80]';
}

export function MatchAnalysisPanel({
  report,
  loading,
  error,
  onAnalyze,
}: MatchAnalysisPanelProps) {
  if (loading) {
    return (
      <div
        data-testid="match-analysis-loading"
        className="rounded-xl border border-[#e1bc70]/30 bg-[#081b15] p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg border border-[#e1bc70]/40 bg-[#153529] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-[#f4d78e] animate-pulse" />
          </div>
          <div>
            <div className="text-sm font-bold text-white">AIが対局内容を詳細分析しています…</div>
            <div className="text-xs text-[#9cb0a5] mt-0.5">
              各局の宣言判断・役職別パフォーマンス・失点要因を採点中
            </div>
          </div>
        </div>
        <div className="h-1.5 w-full sm:w-36 rounded-full bg-white/10 overflow-hidden">
          <div className="h-full w-2/3 rounded-full bg-[#e1bc70] animate-pulse" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        data-testid="match-analysis-error"
        className="rounded-xl border border-[#ff8a80]/40 bg-[#2a1413] p-4 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <AlertTriangle className="w-4 h-4 text-[#ff9e82] shrink-0 mt-0.5" />
          <div className="text-xs text-[#ffd2cc] leading-relaxed">{error}</div>
        </div>
        <button
          type="button"
          onClick={() => onAnalyze(true)}
          className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ff9e82]/45 bg-[#3d1c19] hover:bg-[#4e2320] text-xs font-bold text-[#ffd2cc] whitespace-nowrap transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          再試行
        </button>
      </div>
    );
  }

  if (!report) return null;

  return (
    <section
      aria-label="AI詳細分析レポート"
      data-testid="match-analysis-report"
      className="rounded-xl border border-[#e1bc70]/35 bg-[#071813] p-4 sm:p-5 space-y-5"
    >
      {/* Header: Overall Score + Grade + Headline + Summary */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-white/10">
        <div className="flex items-start gap-4 min-w-0">
          <div className="shrink-0 rounded-xl border border-[#e1bc70]/40 bg-[#0d2720] px-3.5 py-2.5 text-center min-w-[92px]">
            <div className="text-[10px] font-bold text-[#9cb0a5] tracking-wider">総合評価</div>
            <div className="flex items-baseline justify-center gap-0.5 mt-0.5">
              <span
                data-testid="analysis-overall-score"
                className="font-mono-num text-3xl font-extrabold text-[#f4d78e] leading-none"
              >
                {report.overallScore}
              </span>
              <span className="font-mono-num text-xs text-[#9cb0a5]">/100</span>
            </div>
            <div
              data-testid="analysis-grade"
              className={`mt-1.5 inline-block px-2 py-0.5 rounded border font-mono-num text-xs font-extrabold ${gradeAccent(report.grade)}`}
            >
              RANK {report.grade}
            </div>
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#f4d78e]">
                <Sparkles className="w-3.5 h-3.5" />
                AI対局コーチ総評
              </span>
              <span className="font-mono-num text-[10px] text-[#7f968a]">
                {new Date(report.analyzedAt).toLocaleString('ja-JP')}
              </span>
            </div>
            <h3 className="text-sm sm:text-base font-bold text-white leading-snug">
              {report.headline}
            </h3>
            <p className="text-xs sm:text-[13px] text-[#c7d8cf] leading-relaxed">
              {report.summary}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onAnalyze(true)}
          className="self-start shrink-0 min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-white/15 bg-[#0c241d] hover:border-[#e1bc70]/50 text-[11px] font-bold text-[#cbd8d1] hover:text-[#f4d78e] whitespace-nowrap transition-colors"
        >
          <RefreshCw className="w-3 h-3" />
          再分析
        </button>
      </div>

      {/* 5-Axis Subscores */}
      <div className="space-y-2">
        <h4 className="text-xs font-bold text-[#d5e3dc]">項目別プレイ評価</h4>
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
          {SUBSCORE_META.map(item => {
            const val = report.subScores[item.key];
            return (
              <div key={item.key} className="p-2.5 rounded-lg bg-[#0b211b] border border-white/8">
                <div className="flex items-baseline justify-between gap-1">
                  <span className="text-[11px] text-[#a5bab0]">{item.label}</span>
                  <span className="font-mono-num text-sm font-bold text-white">{val}</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${scoreBarColor(val)}`}
                    style={{ width: `${val}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Mistakes Breakdown */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-bold text-[#ffbfb7] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-[#ff9e82]" />
            ミス・改善ポイント診断（{report.mistakes.length}件）
          </h4>
        </div>

        {report.mistakes.length === 0 ? (
          <div className="p-3.5 rounded-lg border border-[#5ede97]/25 bg-[#0b271e] text-xs text-[#a6e7c5]">
            大きなミスは検出されませんでした。安定した判断ができています。
          </div>
        ) : (
          <div className="space-y-2.5">
            {report.mistakes.map((m, idx) => {
              const sev = SEVERITY_META[m.severity] || SEVERITY_META.major;
              return (
                <div
                  key={`${m.round ?? 'all'}-${idx}`}
                  data-testid="analysis-mistake-card"
                  className={`p-3.5 rounded-xl bg-[#0a1f19] border ${sev.borderClass} space-y-2`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${sev.badgeClass}`}>
                      {sev.label}
                    </span>
                    <span className="font-mono-num text-[11px] font-bold text-[#f4d78e]">
                      {m.round !== null ? `第${m.round}局` : '対局全体'}
                    </span>
                    <span className="text-[11px] text-[#8fa59a]">· {m.category}</span>
                    <span className="text-xs font-bold text-white">{m.title}</span>
                  </div>
                  <p className="text-xs text-[#cbd8d1] leading-relaxed">{m.detail}</p>
                  {m.improvement && (
                    <div className="pt-1.5 border-t border-white/8 text-xs text-[#a7e6c4] leading-relaxed">
                      <span className="font-bold text-[#83e3b4]">改善策：</span>
                      {m.improvement}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Strengths + Next Match Advice */}
      {(report.strengths.length > 0 || report.nextMatchAdvice.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {report.strengths.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#0a211a] border border-[#5ede97]/20 space-y-2">
              <h4 className="text-xs font-bold text-[#83e3b4] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                良かったプレイ・強み
              </h4>
              <ul className="space-y-1.5 text-xs text-[#cbd8d1] leading-relaxed">
                {report.strengths.map((s, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="text-[#5ede97] font-bold shrink-0">•</span>
                    <span>{s}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.nextMatchAdvice.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#0a211a] border border-[#e1bc70]/25 space-y-2">
              <h4 className="text-xs font-bold text-[#f4d78e] flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5" />
                次戦に向けた意識ポイント
              </h4>
              <ul className="space-y-1.5 text-xs text-[#cbd8d1] leading-relaxed">
                {report.nextMatchAdvice.map((a, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="text-[#e1bc70] font-bold shrink-0">{i + 1}.</span>
                    <span>{a}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Round-by-Round AI Scoring */}
      {report.roundReviews.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-xs font-bold text-[#d5e3dc] flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-[#e1bc70]" />
            各局AI採点・一言講評
          </h4>
          <div className="divide-y divide-white/6 rounded-xl border border-white/8 bg-[#091d17] overflow-hidden">
            {report.roundReviews.map(rr => {
              const vm = VERDICT_META[rr.verdict] || VERDICT_META.good;
              return (
                <div
                  key={rr.round}
                  className="px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 text-xs"
                >
                  <div className="flex items-center gap-2 shrink-0 sm:w-[132px]">
                    <span className="font-mono-num font-bold text-[#b5c7bd] w-8">R{rr.round}</span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${vm.className}`}>
                      {vm.label}
                    </span>
                    <span className="font-mono-num font-bold text-white">{rr.score}点</span>
                  </div>
                  <p className="text-[#cbd8d1] leading-relaxed flex-1">{rr.note}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
