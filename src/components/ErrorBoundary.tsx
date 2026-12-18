import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || '予期しないエラーが発生しました。',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      let friendly = '画面の描画中にエラーが発生しました。再読み込みしてください。';
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.operationType) {
          friendly = `データの同期に失敗しました（${parsed.operationType}）。ログイン状態をご確認のうえ再読み込みしてください。`;
        }
      } catch {}

      return (
        <div className="min-h-[100dvh] flex items-center justify-center pt-[calc(1.5rem+var(--safe-top))] pb-[calc(1.5rem+var(--safe-bottom))] pl-[calc(1.5rem+var(--safe-left))] pr-[calc(1.5rem+var(--safe-right))] bg-[#071914] text-[#edf3ed]">
          <div className="w-full max-w-md p-6 rounded-xl border border-[#e1bc70]/40 bg-[#0d2720] shadow-2xl space-y-4">
            <h1 className="font-display text-2xl font-bold text-[#f4d78e]">エラーが発生しました</h1>
            <p className="text-sm text-[#cedad3] leading-relaxed">{friendly}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] w-full py-2.5 rounded-lg bg-[#e1bc70] hover:bg-[#edd08b] text-[#0c2019] font-bold text-sm"
            >
              再読み込み
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
