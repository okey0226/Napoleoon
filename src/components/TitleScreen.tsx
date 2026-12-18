import { useEffect, useState } from 'react';
import { Volume2, VolumeX, User, ChevronRight } from 'lucide-react';
import type { UserProfile } from '../types/app.ts';
import titleSalonBackdrop from '../assets/images/title_salon_backdrop_1795258754146.jpg';

interface TitleScreenProps {
  profile: UserProfile | null;
  muted: boolean;
  onStart: () => void;
  onToggleMute: () => void;
  onOpenProfile: () => void;
}

export function TitleScreen({
  profile,
  muted,
  onStart,
  onToggleMute,
  onOpenProfile,
}: TitleScreenProps) {
  const [bgFailed, setBgFailed] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onStart();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onStart]);

  return (
    <div className="relative min-h-[100dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] flex flex-col justify-between overflow-hidden select-none bg-[#061310]">
      {/* Full-bleed atmospheric salon backdrop */}
      <div className="absolute inset-0 pointer-events-none" aria-hidden="true">
        {!bgFailed && (
          <img
            src={titleSalonBackdrop}
            alt=""
            referrerPolicy="no-referrer"
            onError={() => setBgFailed(true)}
            className="w-full h-full object-cover object-center scale-[1.02] opacity-60"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#05110e]/82 via-[#071814]/65 to-[#040d0b]/92" />
      </div>

      {/* Top Navigation Bar */}
      <header className="relative z-20 w-full pt-[var(--safe-top)]">
        <div className="max-w-[1380px] mx-auto px-3.5 sm:px-8 h-16 sm:h-20 flex items-center justify-between gap-2 sm:gap-4">
          <div className="font-display text-xl sm:text-2xl font-bold tracking-wider text-[#f5e7c4] whitespace-nowrap shrink-0">
            Napoleon
          </div>

          <nav className="flex items-center gap-1 sm:gap-5 min-w-0">
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? '音声オン' : '音声オフ'}
              className="min-h-[44px] min-w-[40px] sm:min-w-[44px] flex items-center justify-center text-[#d4dfd9] hover:text-[#f4d78e] transition-colors shrink-0 cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#e1bc70]" />}
            </button>
            <button
              type="button"
              onClick={onOpenProfile}
              className="min-h-[44px] flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-2 rounded-lg border border-[#e1bc70]/45 bg-[#0b211b]/90 hover:bg-[#133329] text-xs font-semibold text-[#f4d78e] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {profile?.photoURL ? (
                <img
                  src={profile.photoURL}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-5 h-5 rounded-full object-cover border border-[#e1bc70]/60"
                />
              ) : (
                <User className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="max-w-[100px] sm:max-w-[140px] truncate">
                {profile ? (
                  `${profile.id} · R${profile.rating}`
                ) : (
                  <>
                    <span className="sm:hidden">ログイン</span>
                    <span className="hidden sm:inline">Googleログイン</span>
                  </>
                )}
              </span>
            </button>
          </nav>
        </div>
      </header>

      {/* Centered Minimal Hero Lockup */}
      <main className="relative z-10 flex-1 w-full max-w-3xl mx-auto px-5 sm:px-10 py-10 flex flex-col items-center justify-center text-center">
        <div className="font-display text-4xl text-[#e1bc70]/85 mb-2" aria-hidden="true">
          ♠
        </div>

        <h1
          className="font-display text-6xl sm:text-8xl xl:text-[6.75rem] font-bold tracking-tight text-[#fbf6ea] leading-[0.95] drop-shadow-[0_12px_36px_rgba(0,0,0,0.75)]"
          style={{ textWrap: 'balance' }}
        >
          Napoleon
        </h1>

        <div className="mt-6 h-px w-28 bg-gradient-to-r from-transparent via-[#e1bc70] to-transparent" />

        <div className="mt-10 flex items-center justify-center w-full sm:w-auto">
          <button
            type="button"
            data-start="true"
            onClick={onStart}
            className="btn-gold-cta w-full sm:w-auto min-w-[260px] min-h-[56px] px-12 py-3.5 rounded-md font-black tracking-[0.18em] text-sm sm:text-base flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <span className="relative z-10">START</span>
            <ChevronRight className="relative z-10 w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
      </main>

      <div className="h-8 shrink-0" aria-hidden="true" />
    </div>
  );
}
