import { X, Download, BookOpen } from 'lucide-react';
import type { GameLogItem } from '../types/app.ts';

interface RulesModalProps {
  open: boolean;
  onClose: () => void;
}

const RULE_CHAPTERS = [
  {
    num: '01',
    title: '基本構成',
    body: '5人・10局制（第10局は得点2倍のオールラスト）。時計回りに進行し、10局終了時の合計スコアで順位を決定します。',
  },
  {
    num: '02',
    title: 'オールグリーン（配り直し）',
    body: '初期手札に絵札（10・J・Q・K・A）が1枚もない場合、最大5回まで配り直しが発生し、局倍率が+1されます。',
  },
  {
    num: '03',
    title: '競り・副官・浮き札',
    body: '13〜20（♣ < ♦ < ♥ < ♠ < NT）で競り、最高宣言者がナポレオンとなります。最高宣言枚数が13のうちは、現在の立ちを下回る13スートでも所持札のアピールとして宣言できます（有効な立ちは既存のまま変わりません）。ナポレオンは浮き札2枚を加えて2枚捨て、副官を指名します（プレイ開始前なら捨て札選択・副官指名から競りに戻れます。捨てた絵札はプレイ開始時に公開され連合軍の共有点になります）。',
  },
  {
    num: '04',
    title: 'カードの強さ',
    body: '♥Q（♠A同場時） > ♠A > 正J > 裏J > セイム2（2巡目以降・全員フォロー時） > 切札 > リードスート。1巡目の2は出せますがセイム2は不成立です。',
  },
  {
    num: '05',
    title: '勝敗判定',
    body: 'ナポレオン軍が宣言枚数以上の絵札を獲得すれば勝利。ただし宣言20未満で20点全取りした場合はナポレオン軍の敗北となります。',
  },
  {
    num: '06',
    title: 'オーラス（第10局）の最低宣言とアピール制限',
    body: 'オーラス競り前に「通常（5位立ち・他家副官）」「組んだら（5位立ち・4位副官）」「逆組み（4位立ち・5位副官）」の最低宣言枚数を全員で確認して進行します。通常と組んだらの最低宣言枚数が同じ場合や、最下位が同点（両方4位タイ表示）の場合はアピール（J・マイティの所持確認）は聞けません。',
  },
  {
    num: '07',
    title: 'レート計算（順位点＋素点＋高宣言・一人立ちボーナス）',
    body: '最終順位点（1位 +20 / 2位 +8 / 3位 0 / 4位 -8 / 5位 -20）＋ 持ち点×0.5 に加え、16以上で立って勝つとボーナスが加算されます（16勝：ナポ+3／連合各-1、17勝：+6／各-2、18〜20勝：+9／各-3）。また一人立ちは15勝以上で一律ナポレオン+8／他全員-2（いずれも失敗時のペナルティなし）。',
  },
  {
    num: '08',
    title: '確定ポカ検知と味方補填',
    body: 'ルール上100%損しかしない3種のポカ（①確定負けの場への絵札献上、②5番手で味方確定勝ちへの切り札・最強札被せ、③最強確定札の抱え落ち）のみ機械的に -4pt 減点し、同陣営の味方へ全額補填します（副官未公開時や20点全取り回避・マストフォロー制約時は除外）。',
  },
];

export function RulesModal({ open, onClose }: RulesModalProps) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rules-title"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="game-panel-surface w-full max-w-2xl max-h-[86dvh] flex flex-col rounded-2xl border border-[#e1bc70]/40 text-[#edf3ed] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#e1bc70]/20 bg-[#071813]/70">
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-5 h-5 text-[#e1bc70]" />
            <div>
              <p className="font-display text-[10px] tracking-[0.24em] uppercase text-[#e1bc70]/80 leading-none">
                RULEBOOK
              </p>
              <h2 id="rules-title" className="font-display text-2xl font-bold text-white leading-tight">
                ナポレオン ルール
              </h2>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#a7bab0] hover:text-white hover:bg-white/5 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto emerald-scroll space-y-4">
          {/* Quick card hierarchy ribbon */}
          <div className="p-3.5 rounded-xl bg-[#071813]/90 border border-[#e1bc70]/25">
            <div className="text-[11px] font-bold text-[#e1bc70] mb-1.5">主要カードの強さ順</div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono-num text-xs font-bold text-white">
              <span className="text-[#ff8f85]">♥Q</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span className="text-[#f4d78e]">♠A</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span>正J</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span>裏J</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span className="text-[#83e3b4]">セイム2</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span>切札</span>
              <span className="text-[#6e877a]">&gt;</span>
              <span className="text-[#a5bab0]">リード</span>
            </div>
          </div>

          <div className="divide-y divide-white/8">
            {RULE_CHAPTERS.map(ch => (
              <div key={ch.num} className="py-3 first:pt-1 last:pb-1 flex items-start gap-3.5">
                <span className="font-display text-lg font-bold text-[#e1bc70]/80 leading-none pt-0.5 shrink-0">
                  {ch.num}.
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#f4d78e] mb-0.5">{ch.title}</h3>
                  <p className="text-xs sm:text-sm leading-relaxed text-[#cedad3]">{ch.body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

interface GameLogModalProps {
  open: boolean;
  logs: GameLogItem[];
  onClose: () => void;
}

export function GameLogModal({ open, logs, onClose }: GameLogModalProps) {
  if (!open) return null;

  const handleDownload = () => {
    const content = logs.map(l => `[R${l.round}] ${l.text}`).join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `napoleon-log-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="log-modal-title"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="game-panel-surface w-full max-w-lg max-h-[82dvh] flex flex-col rounded-2xl border border-[#e1bc70]/40 text-[#edf3ed] overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#e1bc70]/20 bg-[#071813]/70">
          <h2 id="log-modal-title" className="font-display text-xl font-bold text-white">
            対局ログ ({logs.length})
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleDownload}
              className="min-h-[40px] flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#e1bc70]/30 bg-[#102d24] hover:border-[#e1bc70]/60 text-xs font-bold text-[#f4d78e] transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              保存
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="閉じる"
              className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center text-[#a7bab0] hover:text-white hover:bg-white/5 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="p-4 overflow-y-auto emerald-scroll space-y-1.5 text-xs">
          {logs.length === 0 ? (
            <p className="text-[#8ba095] text-center py-8">ログなし</p>
          ) : (
            logs.map(item => (
              <div key={item.id} className="flex items-baseline gap-2.5 py-1.5 border-b border-white/5">
                <span className="font-mono-num text-[10px] text-[#e1bc70] shrink-0">R{item.round}</span>
                <span className="text-[#dce6e0]">{item.text}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
