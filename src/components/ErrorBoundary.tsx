import { Component, type ErrorInfo, type ReactNode } from 'react';
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  copied: boolean;
}

/**
 * 全局 ErrorBoundary：捕获渲染错误并显示兜底 UI，支持重试、刷新应用与复制错误堆栈。
 */
export class ErrorBoundary extends Component<Props, State> {
  private copyTimer: number | null = null;

  override state: State = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('ErrorBoundary caught:', error, info);
  }

  override componentWillUnmount(): void {
    if (this.copyTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.copyTimer);
    }
  }

  reset = () => {
    this.setState({ error: null, copied: false });
  };

  reloadApp = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  copyErrorDetails = async () => {
    const err = this.state.error;
    if (!err) return;
    const payload = [err.message, err.stack].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard?.writeText(payload);
      this.setState({ copied: true });
      if (typeof window !== 'undefined') {
        if (this.copyTimer !== null) window.clearTimeout(this.copyTimer);
        this.copyTimer = window.setTimeout(() => {
          this.setState({ copied: false });
        }, 1600);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  override render() {
    if (this.state.error) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
          <AlertTriangleIcon className="size-12 text-destructive" />
          <div className="max-w-lg space-y-1">
            <h2 className="text-lg font-semibold">应用发生意外错误</h2>
            <p className="text-xs text-muted-foreground">
              可先尝试恢复当前视图；若持续出现，请复制错误信息后刷新应用。
            </p>
            <pre className="mt-2 max-h-60 max-w-lg overflow-auto rounded-lg border bg-muted/30 p-3 text-left font-mono text-xs whitespace-pre-wrap break-words">
              {this.state.error.message}
              {this.state.error.stack ? `\n\n${this.state.error.stack}` : ''}
            </pre>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" onClick={this.reset} className="gap-1.5">
              <RotateCcwIcon className="size-3.5" />
              重试
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={this.reloadApp}
              className="gap-1.5"
            >
              <RefreshCwIcon className="size-3.5" />
              刷新应用
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void this.copyErrorDetails()}
              className="gap-1.5"
            >
              {this.state.copied ? (
                <CheckIcon className="size-3.5 text-emerald-600" />
              ) : (
                <CopyIcon className="size-3.5" />
              )}
              {this.state.copied ? '已复制错误信息' : '复制错误信息'}
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
