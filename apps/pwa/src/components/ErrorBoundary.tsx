import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Enformesis UI error:', error, info.componentStack);
  }

  override render() {
    if (this.state.error) {
      const msg = this.state.error.message || '';
      const isIdbWakeError =
        this.state.error.name === 'DatabaseClosedError' ||
        msg.includes('Connection to Indexed Database server lost');

      return (
        <div className="flex min-h-dvh items-center justify-center bg-paper p-6 text-ink dark:bg-slate-950 dark:text-slate-100">
          <div className="w-full max-w-md space-y-3 rounded-3xl border border-stone-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h1 className="text-lg font-bold text-rose-600 dark:text-rose-400">
              {isIdbWakeError ? 'Storage connection refreshed' : 'Something went wrong'}
            </h1>
            <p className="font-mono text-xs break-words text-stone-600 dark:text-slate-300">
              {isIdbWakeError
                ? 'Safari paused local storage while the app was in the background. Reload to reconnect safely — your saved words are intact.'
                : msg}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-oxford px-4 py-2 text-xs font-semibold text-white"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
