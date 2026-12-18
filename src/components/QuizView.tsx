import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { QUIZ_CATEGORIES, QUIZ_COUNTS, QUIZ_LABELS, makeQuestionId } from '../game/quiz-questions.ts';
import type { QuizCategory, QuizOption } from '../game/quiz-questions.ts';
import type { Card, Rank, Suit } from '../game/constants.ts';
import { PlayingCard } from './PlayingCard.tsx';
import { apiUrl } from '../utils/network.ts';

interface QuizViewProps {
  guestId: string;
  onBack: () => void;
}

interface QuizProgress {
  total: number;
  answered: number;
  perCategory: Record<string, { answered: number; total: number }>;
  nextQuestionId: string;
}

interface QuizQuestionResponse {
  id: string;
  category: QuizCategory;
  title: string;
  scenario: {
    contract: {
      num: number;
      suit: string;
      solo: boolean;
      revealedCall: boolean;
      nap: number;
      deputy: number;
    };
    seat: number;
    hand: string[];
    trick: Array<{ seat: number; card: Card }>;
    trickNo: number;
    call: Card | null;
    discarded: string[];
    points: number[];
  };
  options: QuizOption[];
  myAnswer: number | null;
  reveal: boolean;
  stats: Array<{ index: number; count: number }> | null;
  totalAnswers: number | null;
  aiAnswerIndex: number | null;
  explanation: string | null;
}

function parseCard(id: string): Card {
  return { suit: id[0] as Suit, rank: id.slice(1) as Rank, id };
}

export function QuizView({ guestId, onBack }: QuizViewProps) {
  const [category, setCategory] = useState<QuizCategory>('play');
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState<QuizProgress | null>(null);
  const [question, setQuestion] = useState<QuizQuestionResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const authHeaders = useCallback((): Record<string, string> => {
    return { 'x-guest-id': guestId };
  }, [guestId]);

  const loadProgress = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/quiz/progress'), { headers: authHeaders() });
      if (r.ok) {
        const data: QuizProgress = await r.json();
        setProgress(data);
      }
    } catch {}
  }, [authHeaders]);

  const loadQuestion = useCallback(async (cat: QuizCategory, idx: number) => {
    setLoading(true);
    setError(null);
    try {
      const qid = makeQuestionId(cat, idx);
      const r = await fetch(apiUrl(`/api/quiz/q/${qid}`), { headers: authHeaders() });
      if (!r.ok) throw new Error('問題の読み込みに失敗しました');
      const data: QuizQuestionResponse = await r.json();
      setQuestion(data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    loadProgress();
  }, [loadProgress]);

  useEffect(() => {
    loadQuestion(category, index);
  }, [category, index, loadQuestion]);

  const handleAnswer = async (choiceIndex: number) => {
    if (!question || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(apiUrl('/api/quiz/answer'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ questionId: question.id, choiceIndex }),
      });
      if (!r.ok) throw new Error('回答の送信に失敗しました');
      await Promise.all([loadProgress(), loadQuestion(category, index)]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    try {
      await fetch(apiUrl('/api/quiz/reset'), {
        method: 'POST',
        headers: authHeaders(),
      });
      setConfirmReset(false);
      await Promise.all([loadProgress(), loadQuestion(category, index)]);
    } catch {}
  };

  const maxIdx = QUIZ_COUNTS[category] - 1;
  const seatLabel = (s: number) => {
    if (!question) return `Seat ${s}`;
    if (s === question.scenario.seat) return `あなた (Seat ${s})`;
    if (s === question.scenario.contract.nap) return `ナポレオン (Seat ${s})`;
    if (question.scenario.contract.revealedCall && s === question.scenario.contract.deputy) return `副官 (Seat ${s})`;
    return `Seat ${s}`;
  };

  return (
    <div className="min-h-[100dvh] pt-[calc(1.5rem+var(--safe-top))] pb-[calc(1.5rem+var(--safe-bottom))] pl-[calc(1rem+var(--safe-left))] pr-[calc(1rem+var(--safe-right))] sm:pl-[calc(2rem+var(--safe-left))] sm:pr-[calc(2rem+var(--safe-right))] max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-4 mb-5">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-sm text-[#cbd8d1] hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          機能メニューへ
        </button>

        <div className="flex items-center gap-3 text-xs">
          {progress && (
            <span className="font-mono-num text-[#f4d78e] font-bold">
              回答済 {progress.answered} / {progress.total}
            </span>
          )}
          {confirmReset ? (
            <div className="flex items-center gap-2">
              <span className="text-[#ff9e82]">初期化？</span>
              <button
                type="button"
                onClick={handleReset}
                className="px-2.5 py-1 rounded bg-[#a8322d] hover:bg-[#c23b35] text-white font-bold"
              >
                実行
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1 rounded border border-white/20 text-[#dce6e0]"
              >
                戻す
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="flex items-center gap-1 text-[#9cb0a5] hover:text-white transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              リセット
            </button>
          )}
        </div>
      </div>

      <h1 className="font-display text-3xl sm:text-4xl font-bold text-white mb-5">何切る（50問）</h1>

      {/* Category Switcher + Question Navigator */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex gap-2 w-full sm:w-auto">
          {QUIZ_CATEGORIES.map(cat => {
            const catProg = progress?.perCategory?.[cat];
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setCategory(cat);
                  setIndex(0);
                }}
                className={`min-h-[44px] flex-1 sm:flex-initial px-3.5 sm:px-4 py-2 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[#e1bc70] bg-[#e1bc70] text-[#0c2019]'
                    : 'border-white/15 bg-[#0d2720] text-[#dce6e0] hover:border-[#e1bc70]/40'
                }`}
              >
                {QUIZ_LABELS[cat]}
                {catProg && (
                  <span className="ml-1.5 font-mono-num opacity-80">
                    ({catProg.answered}/{catProg.total})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-end gap-2 w-full sm:w-auto">
          <button
            type="button"
            disabled={index <= 0}
            onClick={() => setIndex(i => Math.max(0, i - 1))}
            aria-label="前の問題"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg border border-white/15 bg-[#0d2720] disabled:opacity-35 text-white hover:border-[#e1bc70]/50"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="font-mono-num text-sm font-bold text-[#f4d78e] min-w-[74px] text-center">
            Q{index + 1} / {QUIZ_COUNTS[category]}
          </span>
          <button
            type="button"
            disabled={index >= maxIdx}
            onClick={() => setIndex(i => Math.min(maxIdx, i + 1))}
            aria-label="次の問題"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg border border-white/15 bg-[#0d2720] disabled:opacity-35 text-white hover:border-[#e1bc70]/50"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded-lg border border-[#ff9e82]/40 bg-[#2d1a18] text-xs text-[#ffbaa6]">
          {error}
        </div>
      )}

      {loading || !question ? (
        <div className="p-10 rounded-xl border border-white/10 bg-[#0b231c] text-center text-sm text-[#9cb0a5]">
          問題を読み込み中...
        </div>
      ) : (
        <div className="space-y-4">
          {/* Scenario Context */}
          <section className="p-5 rounded-xl border border-[#e1bc70]/30 bg-[#0d2720]">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <h2 className="text-base sm:text-lg font-bold text-white">{question.title}</h2>
              <span className="font-mono-num text-xs text-[#e1bc70]">
                宣言 {question.scenario.contract.num}{question.scenario.contract.suit} · 第{question.scenario.trickNo + 1}トリック
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-lg bg-[#081a15] border border-white/10 space-y-1.5">
                <div className="font-bold text-[#e1bc70]">局面情報</div>
                <div className="text-[#dce6e0]">
                  あなた: <strong className="text-white">{seatLabel(question.scenario.seat)}</strong> · ナポレオン: <strong className="text-white">Seat {question.scenario.contract.nap}</strong>
                </div>
                {question.scenario.call && (
                  <div className="text-[#dce6e0]">
                    副官指名札: <strong className="text-[#83e3b4]">{question.scenario.call.id}</strong>{' '}
                    ({question.scenario.contract.revealedCall ? '判明済' : '未公開'})
                  </div>
                )}
                {question.scenario.discarded.length > 0 && (
                  <div className="text-[#ffbaa6]">
                    公開捨て札（絵札）: {question.scenario.discarded.join(' ')}
                  </div>
                )}
                <div className="font-mono-num text-[#9fb3a8]">
                  獲得絵札: {question.scenario.points.map((pt, i) => `S${i}:${pt}`).join(' / ')}
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-[#081a15] border border-white/10">
                <div className="font-bold text-[#e1bc70] mb-2">
                  現在の場（{question.scenario.trick.length === 0 ? '先攻' : `${question.scenario.trick.length}枚`}）
                </div>
                {question.scenario.trick.length === 0 ? (
                  <div className="text-[#8ca196] py-3">先攻リード</div>
                ) : (
                  <div className="flex flex-wrap gap-2.5">
                    {question.scenario.trick.map((t, i) => (
                      <div key={i} className="flex flex-col items-center gap-1">
                        <PlayingCard card={t.card} size="xs" />
                        <span className="text-[10px] font-mono-num text-[#b5c7bd]">S{t.seat}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Hand Display */}
            <div className="mt-4 pt-4 border-t border-white/10">
              <div className="text-xs font-bold text-[#b5c7bd] mb-2">
                手札（{question.scenario.hand.length}枚）
              </div>
              <div className="grid grid-cols-5 sm:flex sm:flex-wrap gap-1.5 justify-items-center">
                {question.scenario.hand.map(cid => (
                  <PlayingCard key={cid} card={parseCard(cid)} size="sm" />
                ))}
              </div>
            </div>
          </section>

          {/* Answer Choices */}
          <section className="p-4 sm:p-5 rounded-xl border border-white/10 bg-[#0b231c]">
            <h3 className="text-sm font-bold text-white mb-3">回答</h3>
            <div className={`grid gap-2 ${question.category === 'play' ? 'grid-cols-2 sm:grid-cols-5' : 'grid-cols-1 sm:grid-cols-2'}`}>
              {question.options.map(opt => {
                const isMine = question.myAnswer === opt.index;
                const isAi = question.reveal && question.aiAnswerIndex === opt.index;
                const voteCount = question.stats?.find(s => s.index === opt.index)?.count ?? 0;
                const votePct = question.totalAnswers ? Math.round((voteCount / question.totalAnswers) * 100) : 0;

                return (
                  <button
                    key={opt.index}
                    type="button"
                    disabled={submitting}
                    onClick={() => handleAnswer(opt.index)}
                    className={`min-h-[44px] flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-left transition-colors ${
                      isAi
                        ? 'border-[#83e3b4] bg-[#133a2d] text-white'
                        : isMine
                          ? 'border-[#e1bc70] bg-[#1b3328] text-white'
                          : 'border-white/15 bg-[#081a15] hover:border-[#e1bc70]/50 text-[#e4ece7]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono-num text-xs font-bold text-[#e1bc70] w-5">
                        {String.fromCharCode(65 + opt.index)}.
                      </span>
                      <span className="font-bold text-sm">{opt.label}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      {question.reveal && (
                        <span className="font-mono-num text-[#9eb2a7]">{votePct}%</span>
                      )}
                      {isAi && <CheckCircle2 className="w-4 h-4 text-[#83e3b4]" />}
                    </div>
                  </button>
                );
              })}
            </div>

            {question.reveal && (
              <div className="mt-4 p-4 rounded-lg border border-[#83e3b4]/35 bg-[#091f19]">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-bold text-[#83e3b4]">
                    {question.myAnswer === question.aiAnswerIndex ? '一致' : '解説'}
                  </span>
                  {question.aiAnswerIndex !== null && (
                    <span className="text-xs font-bold text-[#f4d78e]">
                      AI推奨: {question.options[question.aiAnswerIndex]?.label}
                    </span>
                  )}
                </div>
                <p className="text-xs sm:text-sm text-[#dce8e0] leading-relaxed">{question.explanation}</p>
                {index < maxIdx && (
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setIndex(i => Math.min(maxIdx, i + 1))}
                      className="px-4 py-2 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-xs"
                    >
                      次の問題へ →
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
