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
      return (
        <div className="min-h-dvh flex items-center justify-center p-6 bg-paper dark:bg-slate-950 text-ink dark:text-slate-100">
          <div className="max-w-md w-full rounded-3xl bg-white dark:bg-slate-900 border border-stone-200 dark:border-slate-800 p-6 space-y-3 shadow-sm">
            <h1 className="text-lg font-bold text-rose-600 dark:text-rose-400">
              Something went wrong
            </h1>
            <p className="text-xs font-mono text-stone-600 dark:text-slate-300 break-words">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-xl bg-oxford text-white text-xs font-semibold"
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
