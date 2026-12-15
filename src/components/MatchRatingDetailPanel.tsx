import {
  formatSignedInt,
  type MatchResultPlayerRow,
  type MatchRoundTimelineEntry,
} from '../game/rating-detail.ts';

interface MatchRatingDetailPanelProps {
  rows: MatchResultPlayerRow[];
  timeline: MatchRoundTimelineEntry[];
  mySeat: number;
  isFriendMode: boolean;
  currentRating: number | null;
}

export function MatchRatingDetailPanel({
  rows,
  timeline,
  mySeat,
  isFriendMode,
  currentRating,
}: MatchRatingDetailPanelProps) {
  const myRow = rows.find(r => r.seat === mySeat) ?? rows[0] ?? null;
  const hasAnyAbandon = !isFriendMode && rows.some(r => r.abandonPenalty !== 0);
  const hasAnyCap = rows.some(r => r.capAdjustment !== 0);

  return (
    <div
      role="tabpanel"
      id="panel-rating-history"
      aria-labelledby="tab-rating-history"
      data-testid="rating-history-panel"
      className="space-y-4"
    >
      {myRow && (
        <section
          aria-label="あなたのレート計算内訳"
          data-testid="my-rating-equation"
          className="rounded-xl border border-[#e1bc70]/35 bg-[#0e2d24] p-3.5 sm:p-4 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
            <div className="font-bold text-white">
              {myRow.name}
              <span className="ml-2 text-xs font-normal text-[#b5c7bd] font-mono-num tabular-nums">
                {myRow.placement}位{myRow.isTie ? 'タイ' : ''} · {formatSignedInt(myRow.score)}点
              </span>
            </div>
            <div className="font-mono-num tabular-nums font-bold flex items-center gap-2">
              {!isFriendMode && currentRating !== null && (
                <span className="text-[#dce6e0]">R{currentRating}</span>
              )}
              {myRow.ratingDelta !== null && (
                <span className={myRow.ratingDelta > 0 ? 'text-[#83e3b4]' : myRow.ratingDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}>
                  {formatSignedInt(myRow.ratingDelta)}R
                  {isFriendMode ? '（試算）' : ''}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono-num tabular-nums text-[#dce6e0]">
            <span>
              順位点{' '}
              <strong className={myRow.baseDelta >= 0 ? 'text-[#f4d78e]' : 'text-[#ff9e82]'}>
                {formatSignedInt(myRow.baseDelta)}
              </strong>
            </span>
            <span className="text-[#6c867a]" aria-hidden="true">+</span>
            <span>
              素点(×0.5){' '}
              <strong className={myRow.scoreDelta >= 0 ? 'text-[#83e3b4]' : 'text-[#ff9e82]'}>
                {formatSignedInt(myRow.scoreDelta)}
              </strong>
            </span>
            <span className="text-[#6c867a]" aria-hidden="true">+</span>
            <span>
              高宣言{' '}
              <strong className={myRow.declarationDelta > 0 ? 'text-[#83e3b4]' : myRow.declarationDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}>
                {formatSignedInt(myRow.declarationDelta)}
              </strong>
            </span>
            <span className="text-[#6c867a]" aria-hidden="true">+</span>
            <span>
              最高宣言{' '}
              <strong className={myRow.peakDelta > 0 ? 'text-[#83e3b4]' : myRow.peakDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}>
                {formatSignedInt(myRow.peakDelta)}
              </strong>
            </span>
            {!isFriendMode && myRow.abandonPenalty !== 0 && (
              <>
                <span className="text-[#6c867a]" aria-hidden="true">+</span>
                <span>
                  途中退出 <strong className="text-[#ff9e82]">{formatSignedInt(myRow.abandonPenalty)}</strong>
                </span>
              </>
            )}
            {myRow.capAdjustment !== 0 && (
              <>
                <span className="text-[#6c867a]" aria-hidden="true">+</span>
                <span>
                  上限調整{' '}
                  <strong className="text-[#cbd8d1]">{formatSignedInt(myRow.capAdjustment)}</strong>
                </span>
              </>
            )}
            {myRow.ratingDelta !== null && (
              <>
                <span className="text-[#6c867a]" aria-hidden="true">=</span>
                <strong className={myRow.ratingDelta > 0 ? 'text-[#83e3b4]' : myRow.ratingDelta < 0 ? 'text-[#ff9e82]' : 'text-white'}>
                  {formatSignedInt(myRow.ratingDelta)}R
                </strong>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#9eb5a9] font-mono-num tabular-nums">
            <span>立ち戦績：{myRow.stands}回（{myRow.standWins}勝{myRow.standLosses}敗）</span>
            <span className="text-[#5e786c]" aria-hidden="true">·</span>
            <span>
              最高成功宣言：<strong className="text-[#f4d78e]">{myRow.peakDisplay}</strong>
              {myRow.peakRank !== null ? `（${myRow.peakRank}位）` : ''}
            </span>
          </div>
        </section>
      )}

      <section aria-label="全員のレート内訳" className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-2">
          <h4 className="text-xs sm:text-sm font-bold text-[#f4d78e]">全員のレート計算内訳</h4>
          <span className="text-[11px] text-[#8da79a]">順位点 + 素点(×0.5) + 高宣言 + 最高宣言順位点</span>
        </div>
        <div
          data-testid="rating-breakdown-table"
          className="rounded-xl border border-white/12 bg-[#081914] overflow-x-auto emerald-scroll"
        >
          <table className="w-full min-w-[560px] text-xs font-mono-num tabular-nums">
            <thead>
              <tr className="border-b border-white/10 bg-[#05110d] text-[11px] text-[#9eb2a7]">
                <th className="py-2.5 pl-3 pr-2 text-left font-semibold">順位</th>
                <th className="py-2.5 px-2 text-left font-semibold font-sans">プレイヤー</th>
                <th className="py-2.5 px-2 text-right font-semibold">点数</th>
                <th className="py-2.5 px-2 text-right font-semibold">順位点</th>
                <th className="py-2.5 px-2 text-right font-semibold">素点</th>
                <th className="py-2.5 px-2 text-right font-semibold">高宣言</th>
                <th className="py-2.5 px-2 text-right font-semibold">最高宣言</th>
                {(hasAnyAbandon || hasAnyCap) && <th className="py-2.5 px-2 text-right font-semibold">補正</th>}
                <th className="py-2.5 pl-2 pr-3 text-right font-semibold">合計</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8">
              {rows.map(row => {
                const isMe = row.seat === mySeat;
                const extraAdj = row.abandonPenalty + row.capAdjustment;
                return (
                  <tr
                    key={row.seat}
                    className={isMe ? 'bg-[#123429]/80 text-white' : 'text-[#dce6e0]'}
                  >
                    <td className="py-2.5 pl-3 pr-2 font-bold text-[#e1bc70] whitespace-nowrap">
                      {row.placement}位{row.isTie ? 'タイ' : ''}
                    </td>
                    <td className="py-2.5 px-2 font-sans font-semibold max-w-[140px] truncate">
                      {row.name}
                    </td>
                    <td className="py-2.5 px-2 text-right font-semibold whitespace-nowrap">
                      {formatSignedInt(row.score)}
                    </td>
                    <td className={`py-2.5 px-2 text-right whitespace-nowrap ${row.baseDelta > 0 ? 'text-[#f4d78e]' : row.baseDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}`}>
                      {formatSignedInt(row.baseDelta)}
                    </td>
                    <td className={`py-2.5 px-2 text-right whitespace-nowrap ${row.scoreDelta > 0 ? 'text-[#83e3b4]' : row.scoreDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}`}>
                      {formatSignedInt(row.scoreDelta)}
                    </td>
                    <td className={`py-2.5 px-2 text-right whitespace-nowrap ${row.declarationDelta > 0 ? 'text-[#83e3b4]' : row.declarationDelta < 0 ? 'text-[#ff9e82]' : 'text-[#8da79a]'}`}>
                      {formatSignedInt(row.declarationDelta)}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      <span className={row.peakDelta > 0 ? 'text-[#83e3b4]' : row.peakDelta < 0 ? 'text-[#ff9e82]' : 'text-[#cbd8d1]'}>
                        {formatSignedInt(row.peakDelta)}
                      </span>
                      <span className="ml-1.5 text-[10px] text-[#8da79a]">
                        ({row.peakDisplay})
                      </span>
                    </td>
                    {(hasAnyAbandon || hasAnyCap) && (
                      <td className={`py-2.5 px-2 text-right whitespace-nowrap ${extraAdj < 0 ? 'text-[#ff9e82]' : 'text-[#8da79a]'}`}>
                        {formatSignedInt(extraAdj)}
                      </td>
                    )}
                    <td className={`py-2.5 pl-2 pr-3 text-right font-bold whitespace-nowrap ${
                      row.ratingDelta === null
                        ? 'text-[#8da79a]'
                        : row.ratingDelta > 0
                          ? 'text-[#83e3b4]'
                          : row.ratingDelta < 0
                            ? 'text-[#ff9e82]'
                            : 'text-[#cbd8d1]'
                    }`}>
                      {row.ratingDelta === null ? '—' : `${formatSignedInt(row.ratingDelta)}R`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {timeline.length > 0 && (
        <section aria-label="各局の推移" className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-xs sm:text-sm font-bold text-[#f4d78e]">
              各局の経緯（全{timeline.length}局）
            </h4>
            <span className="text-[11px] text-[#8da79a]">あなたの獲得点数・高宣言ボーナス・最高成功宣言の更新</span>
          </div>
          <div
            data-testid="rating-timeline-list"
            className="rounded-xl border border-white/12 bg-[#081914] divide-y divide-white/8"
          >
            {timeline.map(entry => {
              const myRoundScore = entry.scoreChanges[mySeat] ?? 0;
              const myCumScore = entry.cumulativeScores[mySeat] ?? 0;
              const myDeclBonus = entry.declarationDeltas[mySeat] ?? 0;
              const napDeclBonus = entry.declarationDeltas[entry.nap] ?? 0;

              return (
                <div
                  key={`${entry.roundIndex}-${entry.round}-${entry.bid}-${entry.suit}`}
                  data-testid={`rating-timeline-round-${entry.roundIndex}`}
                  className="px-3.5 py-2.5 space-y-1 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono-num tabular-nums font-bold text-[#e1bc70]">
                        {entry.playoffNumber > 0
                          ? `プレーオフ${entry.playoffNumber > 1 ? entry.playoffNumber : ''}`
                          : `第${entry.round}局`}
                      </span>
                      {entry.isAllLast && (
                        <span className="text-[11px] font-bold text-[#f4d78e]">オーラス2倍</span>
                      )}
                      {entry.allLastReplay && (
                        <span className="text-[11px] font-bold text-[#fcd34d]">最下位同点→PO</span>
                      )}
                      {entry.mult > 1 && (
                        <span className="text-[11px] font-bold text-[#83e3b4]">グリーン{entry.mult}倍</span>
                      )}
                      <span className="font-mono-num tabular-nums font-semibold text-white">
                        {entry.bid}{entry.suit}{entry.solo ? '（ソロ）' : ''}
                      </span>
                      <span className={entry.made ? 'text-[#83e3b4] font-semibold' : 'text-[#ff9e82] font-semibold'}>
                        {entry.allTakeLoss ? '全部取り負け' : entry.made ? '成功' : '失敗'}（{entry.points}点）
                      </span>
                    </div>

                    <div className="font-mono-num tabular-nums flex items-center gap-2 shrink-0">
                      <span className={myRoundScore > 0 ? 'text-[#83e3b4] font-semibold' : myRoundScore < 0 ? 'text-[#ff9e82] font-semibold' : 'text-[#9eb5a9]'}>
                        {formatSignedInt(myRoundScore)}点
                      </span>
                      <span className="text-[#5e786c]" aria-hidden="true">→</span>
                      <span className="text-white font-bold">
                        計 {formatSignedInt(myCumScore)}点
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#9eb5a9]">
                    <span>
                      ナポ: <strong className={entry.nap === mySeat ? 'text-[#f4d78e]' : 'text-[#dce6e0]'}>{entry.napName}</strong>
                      {entry.deputyName && (
                        <>
                          {' / 副官: '}
                          <strong className={entry.deputy === mySeat ? 'text-[#83e3b4]' : 'text-[#dce6e0]'}>{entry.deputyName}</strong>
                        </>
                      )}
                    </span>

                    {napDeclBonus !== 0 && (
                      <>
                        <span className="text-[#5e786c]" aria-hidden="true">·</span>
                        <span className={`font-mono-num tabular-nums ${myDeclBonus > 0 ? 'text-[#83e3b4] font-semibold' : myDeclBonus < 0 ? 'text-[#ff9e82]' : 'text-[#b5c7bd]'}`}>
                          {entry.solo ? 'ソロ高宣言' : '高宣言'}: あなた {formatSignedInt(myDeclBonus)}R
                          {entry.nap !== mySeat ? `（${entry.napName} ${formatSignedInt(napDeclBonus)}R）` : ''}
                        </span>
                      </>
                    )}

                    {entry.peakUpdatedForNap && entry.peakLabelForNap && (
                      <>
                        <span className="text-[#5e786c]" aria-hidden="true">·</span>
                        <span className={entry.nap === mySeat ? 'text-[#f4d78e] font-semibold' : 'text-[#cbd8d1]'}>
                          最高宣言更新（{entry.napName}: {entry.peakLabelForNap}）
                        </span>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
