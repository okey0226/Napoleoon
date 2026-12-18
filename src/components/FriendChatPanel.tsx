import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MessageCircle, Send, WifiOff, X } from 'lucide-react';
import {
  FRIEND_CHAT_MAX_LENGTH,
  formatFriendChatTime,
  type FriendChatMessage,
} from '../utils/friendChat.ts';

// 友人戦限定チャット（チャット廃止の例外、2026-12-17決定）

interface FriendChatPanelProps {
  messages: readonly FriendChatMessage[];
  selfId: string | null;
  wsConnected: boolean;
  onSend: (text: string) => boolean;
  variant: 'lobby' | 'drawer';
  onClose?: () => void;
  title?: string;
  className?: string;
}

export function FriendChatPanel({
  messages,
  selfId,
  wsConnected,
  onSend,
  variant,
  onClose,
  title = '友人戦チャット',
  className = '',
}: FriendChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [viewportMaxHeight, setViewportMaxHeight] = useState<number | null>(null);
  const isComposingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const forceScrollNextRef = useRef(false);
  const prevLengthRef = useRef(messages.length);

  // Track visualViewport for mobile software keyboards so drawer input stays visible
  useEffect(() => {
    if (variant !== 'drawer' || typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const updateViewport = () => {
      const kbHeight = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      setKeyboardOffset(kbHeight);
      setViewportMaxHeight(Math.round(vv.height));
    };
    updateViewport();
    vv.addEventListener('resize', updateViewport);
    vv.addEventListener('scroll', updateViewport);
    return () => {
      vv.removeEventListener('resize', updateViewport);
      vv.removeEventListener('scroll', updateViewport);
    };
  }, [variant]);

  // Initial scroll to bottom on mount
  useEffect(() => {
    const el = logRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    }
  }, []);

  // Auto-scroll on incoming messages only when already near bottom (or right after own send)
  useEffect(() => {
    const el = logRef.current;
    const grew = messages.length > prevLengthRef.current;
    prevLengthRef.current = messages.length;
    if (!el || (!grew && !forceScrollNextRef.current)) return;
    if (forceScrollNextRef.current || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
    }
    forceScrollNextRef.current = false;
  }, [messages]);

  const handleLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distFromBottom <= 36;
  };

  // Attach direct DOM composition listeners in addition to React handlers
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const onStart = () => {
      isComposingRef.current = true;
    };
    const onEnd = () => {
      isComposingRef.current = false;
    };
    el.addEventListener('compositionstart', onStart);
    el.addEventListener('compositionend', onEnd);
    return () => {
      el.removeEventListener('compositionstart', onStart);
      el.removeEventListener('compositionend', onEnd);
    };
  }, []);

  const submitMessage = () => {
    const trimmed = draft.trim();
    if (!trimmed || !wsConnected) return;
    forceScrollNextRef.current = true;
    const sent = onSend(trimmed);
    if (sent) {
      setDraft('');
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else {
      forceScrollNextRef.current = false;
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    if (isComposingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      return;
    }
    e.preventDefault();
    submitMessage();
  };

  const trimmedDraft = draft.trim();
  const canSubmit = trimmedDraft.length > 0 && wsConnected;

  const drawerMobileStyle =
    variant === 'drawer' && typeof window !== 'undefined' && window.innerWidth < 640
      ? {
          ...(keyboardOffset > 0 ? { bottom: `${keyboardOffset}px` } : {}),
          ...(viewportMaxHeight
            ? { maxHeight: `${Math.max(220, Math.min(420, Math.round(viewportMaxHeight * 0.62)))}px` }
            : {}),
        }
      : undefined;

  const logBody = (
    <div
      ref={logRef}
      role="log"
      aria-live="polite"
      aria-label="チャット履歴"
      data-testid="friend-chat-log"
      onScroll={handleLogScroll}
      className={
        variant === 'drawer'
          ? 'flex-1 min-h-0 overflow-y-auto emerald-scroll px-3 py-2 space-y-1.5'
          : 'h-[120px] sm:h-[140px] overflow-y-auto emerald-scroll px-2.5 py-2 space-y-1.5 rounded-md border border-white/10 bg-[#071913]/85'
      }
    >
      {messages.length === 0 ? (
        <div
          data-testid="friend-chat-empty"
          className="h-full min-h-[60px] flex items-center justify-center text-[11px] text-[#839f91] select-none"
        >
          まだメッセージはありません
        </div>
      ) : (
        messages.map(m => {
          const isSelf = Boolean(selfId && m.senderId === selfId);
          return (
            <div
              key={m.id}
              data-testid="friend-chat-item"
              data-self={isSelf ? 'true' : 'false'}
              className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[88%] rounded-lg px-2.5 py-1.5 border text-xs leading-snug break-words ${
                  isSelf
                    ? 'border-[#83e3b4]/35 bg-[#123c2f]/90 text-[#eef8f3]'
                    : 'border-white/12 bg-[#0b231b]/95 text-[#e4ece7]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2 text-[10px] mb-0.5">
                  <span className={`font-bold truncate max-w-[140px] ${isSelf ? 'text-[#9cf0c5]' : 'text-[#e1bc70]'}`}>
                    {m.senderName}
                  </span>
                  <span className="font-mono-num text-[#87a295] shrink-0">
                    {formatFriendChatTime(m.at)}
                  </span>
                </div>
                <div className="whitespace-pre-wrap break-words select-text">{m.text}</div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  const inputRow = (
    <div className={variant === 'drawer' ? 'shrink-0 border-t border-white/10 px-3 pt-2' : 'pt-2'}>
      {!wsConnected && (
        <div
          role="status"
          data-testid="friend-chat-offline-notice"
          className="mb-1.5 flex items-center gap-1.5 text-[11px] text-[#ffb4a8]"
        >
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>接続中・再接続中のため送信できません</span>
        </div>
      )}
      <div className="flex items-center gap-2 min-w-0">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            isComposingRef.current = true;
          }}
          onCompositionEnd={() => {
            isComposingRef.current = false;
          }}
          maxLength={FRIEND_CHAT_MAX_LENGTH}
          enterKeyHint="send"
          placeholder="メッセージを入力"
          aria-label="メッセージを入力"
          data-testid="friend-chat-input"
          className="min-w-0 flex-1 min-h-[44px] px-3 py-2 rounded-lg border border-white/15 bg-[#061510] text-base sm:text-xs text-white placeholder:text-[#769184] focus:outline-none focus:border-[#e1bc70]"
        />
        <button
          type="button"
          onClick={submitMessage}
          disabled={!canSubmit}
          aria-label="送信"
          data-testid="friend-chat-send-btn"
          className="min-h-[44px] min-w-[44px] px-3.5 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] disabled:opacity-40 disabled:hover:bg-[#e1bc70] text-[#0c2019] font-extrabold text-xs flex items-center justify-center gap-1 shrink-0 cursor-pointer disabled:cursor-not-allowed transition-colors"
        >
          <Send className="w-3.5 h-3.5" />
          <span>送信</span>
        </button>
      </div>
    </div>
  );

  if (variant === 'lobby') {
    return (
      <section
        aria-label={title}
        data-testid="friend-lobby-chat"
        className={`w-full border-t border-[#b89450]/30 pt-2.5 mt-1 min-w-0 ${className}`}
      >
        <div className="flex items-center justify-between gap-2 mb-1.5 px-0.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#e1bc70]">
            <MessageCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{title}</span>
          </div>
          <span className="text-[10px] text-[#8da79a]">友人戦メンバー限定 · 最大{FRIEND_CHAT_MAX_LENGTH}文字</span>
        </div>
        {logBody}
        {inputRow}
      </section>
    );
  }

  return (
    <aside
      role="dialog"
      aria-label={title}
      data-testid="friend-chat-drawer"
      style={drawerMobileStyle}
      className={`fixed inset-x-0 bottom-0 z-50 h-[min(56dvh,420px)] sm:inset-x-auto sm:right-[max(1rem,var(--safe-right))] sm:bottom-[calc(4.25rem+var(--safe-bottom))] sm:w-[350px] sm:h-[min(440px,calc(100dvh-7.5rem))] flex flex-col rounded-t-2xl sm:rounded-xl border border-[#e1bc70]/55 bg-[#071813]/98 text-[#eef4ee] shadow-[0_20px_50px_rgba(0,0,0,0.82)] backdrop-blur-md ${
        keyboardOffset > 0 ? 'pb-2 sm:pb-3' : 'pb-[max(0.75rem,var(--safe-bottom))] sm:pb-3'
      } ${className}`}
    >
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-white/10">
        <div className="flex items-center gap-1.5 min-w-0">
          <MessageCircle className="w-4 h-4 text-[#e1bc70] shrink-0" />
          <span className="text-xs font-bold text-[#f4d78e] truncate">{title}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="チャットを閉じる"
          data-testid="friend-chat-close-btn"
          className="min-h-[44px] min-w-[44px] -my-1.5 -mr-1.5 flex items-center justify-center rounded-lg text-[#cbd8d1] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      {logBody}
      {inputRow}
    </aside>
  );
}
