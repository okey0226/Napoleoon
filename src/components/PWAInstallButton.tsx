import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#e1bc70]/40 bg-[#1a291f] hover:border-[#e1bc70]/70 text-[11px] font-bold text-[#f4d78e] whitespace-nowrap transition-colors cursor-pointer'
            : 'min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#e1bc70]/45 bg-[#1b2c22] hover:bg-[#233a2d] text-xs font-bold text-[#f4d78e] whitespace-nowrap transition-colors cursor-pointer'
        }
      >
        <Download className="w-3.5 h-3.5" />
        ホーム画面に追加
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'min-h-[36px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[#e1bc70]/40 bg-[#1a291f] hover:border-[#e1bc70]/70 text-[11px] font-bold text-[#f4d78e] whitespace-nowrap transition-colors cursor-pointer'
              : 'min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#e1bc70]/45 bg-[#1b2c22] hover:bg-[#233a2d] text-xs font-bold text-[#f4d78e] whitespace-nowrap transition-colors cursor-pointer'
          }
        >
          <Smartphone className="w-3.5 h-3.5" />
          iPhoneにアプリ追加
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 pt-[calc(1rem+var(--safe-top))] pb-[calc(1rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] backdrop-blur-sm">
            <div className="w-full max-w-sm max-h-[min(90dvh,calc(100dvh-var(--safe-top)-var(--safe-bottom)-2rem))] overflow-y-auto emerald-scroll rounded-2xl border border-[#e1bc70]/40 bg-[#081c16] p-5 text-[#edf4f0] shadow-2xl space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-[#f4d78e]">iPhone / iPad ホーム画面追加</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="閉じる"
                  className="p-1 text-[#9eb2a7] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-[#c7d8cf] leading-relaxed">
                iPhoneで別アプリ操作中に5人集合のプッシュ通知を受け取るには、ホーム画面に追加してから開いてください。
              </p>
              <ol className="text-xs text-[#edf4f0] space-y-1.5 list-decimal list-inside">
                <li>Safari下部の <strong>共有ボタン（□↑）</strong> をタップ</li>
                <li>下にスクロールして <strong>「ホーム画面に追加」</strong> を選択</li>
                <li>追加されたアイコンからアプリを開いて通知をON</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full min-h-[40px] rounded-xl bg-[#e1bc70] text-[#0c2019] font-bold text-xs cursor-pointer"
              >
                閉じる
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
