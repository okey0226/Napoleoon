import { ArrowLeft, Trophy } from 'lucide-react';
import type { PeakCumulativeStanding } from '../game/constants.ts';

interface PeakRankingViewProps {
  standings: PeakCumulativeStanding[];
  mySeat: number;
  completedRoundCount: number;
  isMatchFinished: boolean;
  currentMatchRound: number;
  onClose: () => void;
}

export function PeakRankingView({
  standings,
  mySeat,
  completedRoundCount,
  isMatchFinished,
  currentMatchRound,
  onClose,
}: PeakRankingViewProps) {
  const statusText = isMatchFinished
    ? '全10局終了 · 最終確定'
    : completedRoundCount > 0
      ? `第${completedRoundCount}局終了時点 · 第${currentMatchRound}局進行中`
      : '完了局なし · 10局終了時に確定';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="peak-ranking-page-title"
      data-testid="peak-ranking-page"
      className="fixed inset-0 z-[60] bg-[#061411] bg-[radial-gradient(ellipse_at_50%_20%,#133b30_0%,#0b241d_55%,#061411_100%)] text-[#edf3ed] overflow-y-auto emerald-scroll pt-[calc(1.25rem+var(--safe-top))] pb-[calc(1.25rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:pt-[calc(2rem+var(--safe-top))] sm:pb-[calc(2rem+var(--safe-bottom))] sm:pl-[calc(1.5rem+var(--safe-left))] sm:pr-[calc(1.5rem+var(--safe-right))]"
    >
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            data-testid="close-peak-ranking-btn"
            onClick={onClose}
            className="min-h-[40px] flex items-center gap-2 text-xs font-semibold text-[#c5d6cc] hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            対局に戻る
          </button>
          <span
            data-testid="peak-ranking-status"
            className="text-xs font-mono-num tabular-nums text-[#9eb5a9] whitespace-nowrap"
          >
            {statusText}
          </span>
        </div>

        <header className="space-y-1.5">
          <div className="flex items-center gap-2.5">
            <Trophy className="w-6 h-6 text-[#e1bc70] shrink-0" />
            <h1
              id="peak-ranking-page-title"
              className="font-display text-2xl sm:text-3xl font-bold text-white text-balance"
            >
              最高成功宣言ランキング
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-[#9eb2a7]">
            {isMatchFinished
              ? '全10局で各プレイヤーが達成した最高成功宣言の最終順位と確定レート変動です。'
              : '各プレイヤーが今試合で達成した最高成功宣言の順位です。レート変動は10局終了時に表示されます。'}
          </p>
        </header>

        <section
          aria-label="最高成功宣言順位表"
          data-testid="peak-ranking-table"
          className="game-panel-surface rounded-2xl border border-[#e1bc70]/35 overflow-hidden"
        >
          <div
            className={`grid items-center gap-2 px-4 py-3 border-b border-white/10 bg-[#071813]/75 text-[11px] font-semibold text-[#9eb2a7] ${
              isMatchFinished
                ? 'grid-cols-[5.5rem_1fr_auto_3.25rem_4.5rem]'
                : 'grid-cols-[5.5rem_1fr_auto_3.25rem]'
            }`}
          >
            <span>順位</span>
            <span>プレイヤー</span>
            <span className="text-right">最高成功宣言</span>
            <span className="text-right">軸値</span>
            {isMatchFinished && <span className="text-right">増減レート</span>}
          </div>

          <div className="divide-y divide-white/8">
            {standings.map(item => {
              const rankStr = item.isTie ? `${item.peakRank}位（同点）` : `${item.peakRank}位`;
              const isMe = item.seat === mySeat;
              const deltaStr = item.peakDelta > 0 ? `+${item.peakDelta}R` : `${item.peakDelta}R`;
              return (
                <div
                  key={item.seat}
                  data-testid={`peak-ranking-row-${item.seat}`}
                  className={`grid items-center gap-2 px-4 py-3.5 text-xs sm:text-sm transition-colors ${
                    isMatchFinished
                      ? 'grid-cols-[5.5rem_1fr_auto_3.25rem_4.5rem]'
                      : 'grid-cols-[5.5rem_1fr_auto_3.25rem]'
                  } ${isMe ? 'bg-[#123429]/75 text-white' : 'text-[#dce6e0]'}`}
                >
                  <span className="font-mono-num tabular-nums font-bold text-[#e1bc70] whitespace-nowrap">
                    {rankStr}
                  </span>

                  <div className="min-w-0 flex items-baseline gap-1.5">
                    <span className={`truncate ${isMe ? 'font-bold text-white' : 'font-semibold'}`}>
                      {item.name}
                    </span>
                    {isMe && item.name !== 'あなた' && (
                      <span className="text-[11px] text-[#83e3b4] font-medium shrink-0">（あなた）</span>
                    )}
                  </div>

                  <span className="font-mono-num tabular-nums font-bold text-right text-[#f4d78e] whitespace-nowrap">
                    {item.displayText}
                  </span>

                  <span className="font-mono-num tabular-nums font-bold text-right text-white whitespace-nowrap">
                    {item.peakValue}
                  </span>

                  {isMatchFinished && (
                    <span
                      data-testid={`peak-ranking-delta-${item.seat}`}
                      className={`font-mono-num tabular-nums font-bold text-right whitespace-nowrap ${
                        item.peakDelta > 0
                          ? 'text-[#83e3b4]'
                          : item.peakDelta < 0
                            ? 'text-[#ff9e82]'
                            : 'text-[#9eb5a9]'
                      }`}
                    >
                      {deltaStr}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <section
          aria-label="最高成功宣言の集計ルール"
          className="game-panel-surface rounded-2xl border border-white/12 p-4 sm:p-5 space-y-2 text-xs text-[#b5c7bd]"
        >
          <h2 className="font-bold text-[#f4d78e] text-xs sm:text-sm">集計ルール</h2>
          <p className="leading-relaxed">
            軸値は <span className="font-mono-num text-white">宣言数 ＋ スート補正（♣+0 / ♦+0.1 / ♥+0.2 / ♠+0.3 / NT+0.4）</span> で算出します（例：<span className="font-mono-num text-[#f4d78e]">♦15 (15.1) ＜ ♠15 (15.3) ＜ ♦16 (16.1)</span>）。さらに<span className="text-white font-semibold">ソロ15</span>は <span className="font-mono-num text-white">21〜21.4</span>、<span className="text-white font-semibold">ソロ16〜20</span>は <span className="font-mono-num text-white">22〜26.4</span> となります（成功なし = 12）。
          </p>
          <p className="leading-relaxed">
            集計対象は<span className="text-white font-semibold">ナポレオンとして宣言を成功させた局のみ</span>です（副官としての成功・宣言失敗・全部取り負けは対象外）。
          </p>
        </section>
      </div>
    </div>
  );
}
