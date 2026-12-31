import { useState } from 'react';
import {
  CameraIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  Maximize2Icon,
  MonitorIcon,
  PowerOffIcon,
} from 'lucide-react';

import type { BrowserLiveFrame, BrowserRuntimeStatus } from '@/lib/agi/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';

export interface BrowserLivePaneProps {
  frame: BrowserLiveFrame | null;
  runtime: BrowserRuntimeStatus | null;
  onRefreshScreenshot: () => Promise<BrowserLiveFrame | null> | void;
  onCloseBrowser: () => Promise<void> | void;
  className?: string;
}

function formatFrameTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

/**
 * 本机 CDP Browser Agent 实时视窗面板
 *
 * 展示来自 `claw:browser-screenshot` 事件或手动抓拍的最新页面截屏、
 * 当前 URL / 页面标题、无头或可视窗口标识，以及刷新截屏与关闭会话按钮；
 * 浏览器空闲时展示清晰的空态与本机运行环境状态。
 */
export function BrowserLivePane({
  frame,
  runtime,
  onRefreshScreenshot,
  onCloseBrowser,
  className,
}: BrowserLivePaneProps) {
  const { t } = useI18n();
  const [capturing, setCapturing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const handleRefresh = async () => {
    setCapturing(true);
    try {
      await onRefreshScreenshot();
    } finally {
      setCapturing(false);
    }
  };

  const handleClose = async () => {
    setClosing(true);
    try {
      await onCloseBrowser();
    } finally {
      setClosing(false);
    }
  };

  const isHeadless = frame ? frame.headless : (runtime?.headless ?? true);
  const hasActiveSession = Boolean(frame || runtime?.activeSessionId);
  const runtimeStatusText = runtime
    ? runtime.available
      ? `${runtime.browserName ?? 'Chromium'} · ${runtime.executablePath ?? 'Ready'}`
      : (runtime.error ?? t('settings.browser.notFound'))
    : '';

  return (
    <section
      data-testid="browser-live-pane"
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xs',
        className,
      )}
    >
      {/* 顶栏：标题 + 模式标识 + 快捷操作 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-surface-subtle/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MonitorIcon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate text-xs font-semibold text-foreground">
            {t('browser.title')}
          </span>
          {hasActiveSession && (
            <Badge
              variant="outline"
              data-testid="browser-mode-badge"
              className="h-4.5 gap-1 px-1.5 text-[10px] font-normal"
            >
              {isHeadless ? (
                <EyeOffIcon className="size-2.5" />
              ) : (
                <EyeIcon className="size-2.5" />
              )}
              <span>
                {isHeadless ? t('browser.modeHeadless') : t('browser.modeVisible')}
              </span>
            </Badge>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t('browser.refreshScreenshot')}
            title={t('browser.refreshScreenshot')}
            disabled={capturing}
            onClick={() => void handleRefresh()}
            className="h-6 px-1.5 text-[11px]"
          >
            {capturing ? (
              <Spinner size="sm" className="size-3" />
            ) : (
              <CameraIcon className="size-3" />
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t('browser.closeSession')}
            title={t('browser.closeSession')}
            disabled={closing || !hasActiveSession}
            onClick={() => void handleClose()}
            className="h-6 px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
          >
            <PowerOffIcon className="size-3" />
          </Button>
        </div>
      </div>

      {/* 地址栏与页面标题 */}
      <div className="flex items-center gap-2 border-b border-border/60 bg-background/70 px-3 py-1.5 text-[11px]">
        <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div
            className="truncate font-mono text-[11px] text-foreground"
            title={frame?.url || t('browser.noUrl')}
          >
            {frame?.url || t('browser.noUrl')}
          </div>
          {frame?.title && (
            <div className="truncate text-[10px] text-muted-foreground">
              {frame.title}
            </div>
          )}
        </div>
        {frame && (
          <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
            {t('browser.updatedAt', { time: formatFrameTime(frame.capturedAt) })}
          </span>
        )}
      </div>

      {/* 视窗内容区 */}
      {frame?.imageDataUrl ? (
        <div className="group/shot relative bg-muted/40 p-2">
          <img
            data-testid="browser-live-screenshot"
            src={frame.imageDataUrl}
            alt={frame.title || frame.url || t('browser.title')}
            className="max-h-56 w-full rounded-lg border border-border/70 bg-background object-contain"
          />
          <button
            type="button"
            aria-label={t('browser.title')}
            onClick={() => setLightboxOpen(true)}
            className="absolute right-3.5 bottom-3.5 inline-flex items-center gap-1 rounded-md border border-border/80 bg-background/90 px-2 py-1 text-[10px] font-medium text-foreground opacity-0 shadow-xs backdrop-blur-xs transition-opacity group-hover/shot:opacity-100 focus-visible:opacity-100"
          >
            <Maximize2Icon className="size-3" />
          </button>
        </div>
      ) : (
        <div
          data-testid="browser-live-idle"
          className="flex min-w-0 flex-col items-center justify-center gap-1.5 px-4 py-7 text-center"
        >
          <MonitorIcon className="size-7 text-muted-foreground/45" />
          <div className="text-xs font-medium text-foreground/85">
            {t('browser.idleTitle')}
          </div>
          <p className="max-w-xs text-[11px] leading-relaxed text-muted-foreground">
            {t('browser.idleDesc')}
          </p>
          {runtime && (
            <div className="mt-1 flex w-full min-w-0 justify-center">
              <Badge
                variant="secondary"
                title={runtimeStatusText}
                className="inline-flex max-w-full min-w-0 items-center text-[10px] font-normal"
              >
                <span className="min-w-0 truncate">{runtimeStatusText}</span>
              </Badge>
            </div>
          )}
        </div>
      )}

      {/* 放大预览弹层 */}
      <Dialog open={lightboxOpen} onOpenChange={setLightboxOpen}>
        <DialogContent className="max-h-[90vh] max-w-[90vw] p-3 sm:max-w-[90vw]">
          <DialogHeader>
            <DialogTitle className="truncate text-sm">
              {frame?.title || t('browser.title')}
            </DialogTitle>
            <DialogDescription className="truncate font-mono text-xs">
              {frame?.url || t('browser.noUrl')}
            </DialogDescription>
          </DialogHeader>
          {frame?.imageDataUrl && (
            <img
              src={frame.imageDataUrl}
              alt={frame.title || frame.url}
              className="max-h-[75vh] w-full rounded-lg border border-border object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
