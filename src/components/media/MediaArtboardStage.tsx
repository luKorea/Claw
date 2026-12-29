import { useEffect, useState } from 'react';
import {
  ClapperboardIcon,
  CopyIcon,
  DownloadIcon,
  FilmIcon,
  ImageIcon,
  ImagePlusIcon,
  Maximize2Icon,
  PanelLeftOpenIcon,
  PauseCircleIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Settings2Icon,
  SparklesIcon,
  Trash2Icon,
} from 'lucide-react';

import type { MediaGeneration, MediaKind } from '@/types/media';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';

import {
  buildMediaFilename,
  IMAGE_STARTER_INSPIRATIONS,
  isPlayableVideoUrl,
  VIDEO_STARTER_INSPIRATIONS,
} from './media-studio-helpers';

export interface MediaArtboardStageProps {
  kind: MediaKind;
  item: MediaGeneration | null;
  submitting: boolean;
  sidebarCollapsed: boolean;
  pollingPaused?: boolean;
  pollingTimedOut?: boolean;
  onExpandSidebar: () => void;
  onOpenDefaultModelSettings: () => void;
  onPickStarterPrompt: (prompt: string) => void;
  onInspect: (id: string) => void;
  onHandoffToVideo: (url: string, prompt: string) => void;
  onUseAsReference: (url: string) => void;
  onReuseParams: (item: MediaGeneration) => void;
  onRetryItem?: (item: MediaGeneration) => Promise<void> | void;
  onPollVideo: (id: string) => Promise<void> | void;
  onCancelPolling?: (id: string) => void;
  onResumePolling?: (id: string) => Promise<void> | void;
  onDownload: (url: string, suggestedName: string) => Promise<void> | void;
  onCopyPrompt: (prompt: string) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
}

/**
 * 右侧纯净视觉主画布（52px 静谧顶栏 + 100% 原比例无裁剪展台）：
 * - 顶栏与左侧 52px 侧栏水平严丝合缝对齐，承载当前作品元数据、上下文操作与默认模型快捷入口
 * - 中央展台坚持 `object-contain` 无裁切呈现作品；空白新建态展示 3 张可点击灵感卡片
 */
export function MediaArtboardStage({
  kind,
  item,
  submitting,
  sidebarCollapsed,
  pollingPaused = false,
  pollingTimedOut = false,
  onExpandSidebar,
  onOpenDefaultModelSettings,
  onPickStarterPrompt,
  onInspect,
  onHandoffToVideo,
  onUseAsReference,
  onReuseParams,
  onRetryItem,
  onPollVideo,
  onCancelPolling,
  onResumePolling,
  onDownload,
  onCopyPrompt,
  onDelete,
}: MediaArtboardStageProps) {
  const isImage = kind === 'image';
  const [variantIdx, setVariantIdx] = useState(0);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    setVariantIdx(0);
    setConfirmDeleteOpen(false);
  }, [item?.id]);

  const outputs = item?.outputUrls ?? [];
  const safeVariantIdx = Math.min(variantIdx, Math.max(0, outputs.length - 1));
  const activeUrl = outputs[safeVariantIdx] ?? item?.thumbnailUrl;
  const isRunning = item?.status === 'queued' || item?.status === 'running';
  const isFailed = item?.status === 'failed';
  const progress = item ? Math.min(100, Math.max(0, Math.round(item.progress))) : 0;
  const playable = isPlayableVideoUrl(activeUrl);
  const inspirations = isImage
    ? IMAGE_STARTER_INSPIRATIONS
    : VIDEO_STARTER_INSPIRATIONS;

  const modeLabel = item
    ? item.kind === 'image'
      ? item.mode === 'i2i'
        ? '图生图'
        : '文生图'
      : item.mode === 'i2v'
        ? '首尾帧'
        : '文生视频'
    : null;

  const headerContextKey = `${kind}-${item?.id ?? 'blank'}-${item?.status ?? 'none'}`;
  const stageSwapKey = submitting
    ? `${kind}-submitting`
    : `${kind}-${item?.id ?? 'blank'}-${item?.status ?? 'none'}-${safeVariantIdx}`;

  return (
    <>
      {/* Single 52px Quiet Header */}
      <header className="@container flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background/95 px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs">
          {sidebarCollapsed && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="展开侧栏"
              title="展开侧栏"
              onClick={onExpandSidebar}
              className="claw-panel-enter claw-press size-7 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <PanelLeftOpenIcon className="size-4" />
            </Button>
          )}

          <div
            key={headerContextKey}
            className="claw-panel-enter flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
          >
            {item ? (
              <>
                {modeLabel && (
                  <Badge
                    variant="secondary"
                    className="shrink-0 px-1.5 py-0 text-[10px]"
                  >
                    {modeLabel}
                  </Badge>
                )}
                <span
                  title={item.model}
                  className="min-w-0 truncate font-mono text-xs font-medium text-foreground"
                >
                  {item.model}
                </span>
                <span className="hidden shrink-0 whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums @[560px]:inline">
                  {item.aspectRatio} · {item.resolution}
                  {item.kind === 'video' ? ` · ${item.durationSecs ?? 5}s` : ''}
                </span>
                {outputs.length > 1 && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                    {safeVariantIdx + 1} / {outputs.length}
                  </span>
                )}
              </>
            ) : (
              <span className="truncate text-sm font-medium text-foreground">
                {isImage ? '新建图像创作' : '新建视频创作'}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5 @[720px]:gap-1">
          {item && (
            <div
              key={`${item.id}-${item.status}`}
              className="claw-panel-enter flex items-center gap-0.5 @[720px]:gap-1"
            >
              {isImage && activeUrl && !isRunning && !isFailed && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="以此图生视频"
                    title="以此图生视频"
                    className="h-7 gap-1 px-1.5 text-xs text-primary hover:bg-primary/10 hover:text-primary @[720px]:px-2"
                    onClick={() => onHandoffToVideo(activeUrl, item.prompt)}
                  >
                    <FilmIcon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[720px]:inline">
                      以此图生视频
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="设为参考图"
                    title="设为参考图"
                    className="h-7 gap-1 px-1.5 text-xs @[720px]:px-2"
                    onClick={() => onUseAsReference(activeUrl)}
                  >
                    <ImagePlusIcon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[720px]:inline">
                      设为参考图
                    </span>
                  </Button>
                </>
              )}

              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="做同款"
                title="做同款"
                className="h-7 gap-1 px-1.5 text-xs @[720px]:px-2"
                onClick={() => onReuseParams(item)}
              >
                <RotateCcwIcon className="size-3.5 shrink-0" />
                <span className="hidden whitespace-nowrap @[720px]:inline">
                  做同款
                </span>
              </Button>

              {activeUrl && !isRunning && !isFailed && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`放大检视：${item.prompt}`}
                    title="放大检视"
                    className="h-7 gap-1 px-1.5 text-xs @[720px]:px-2"
                    onClick={() => onInspect(item.id)}
                  >
                    <Maximize2Icon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[720px]:inline">
                      检视
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="下载"
                    title="下载"
                    className="h-7 gap-1 px-1.5 text-xs @[720px]:px-2"
                    onClick={() =>
                      void onDownload(
                        activeUrl,
                        buildMediaFilename(item, safeVariantIdx),
                      )
                    }
                  >
                    <DownloadIcon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[720px]:inline">
                      下载
                    </span>
                  </Button>
                </>
              )}

              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                title="复制提示词"
                aria-label="复制提示词"
                className="size-7 text-muted-foreground hover:text-foreground"
                onClick={() => void onCopyPrompt(item.prompt)}
              >
                <CopyIcon className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                title="删除该作品"
                aria-label={isImage ? '删除作品' : '删除视频'}
                className="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setConfirmDeleteOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>

              <span
                aria-hidden="true"
                className="mx-0.5 h-4 w-px bg-border/70 @[720px]:mx-1"
              />
            </div>
          )}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="默认模型"
            title="默认模型"
            onClick={onOpenDefaultModelSettings}
            className="h-7 gap-1.5 rounded-lg px-1.5 text-xs text-muted-foreground hover:text-foreground @[720px]:px-2"
          >
            <Settings2Icon className="size-3.5 shrink-0" />
            <span className="hidden whitespace-nowrap @[720px]:inline">
              默认模型
            </span>
          </Button>
        </div>
      </header>

      {/* Spacious Uncropped Artboard Stage */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-surface-subtle/30 p-3.5 sm:p-5 lg:p-7 dark:bg-rail">
        <div
          key={stageSwapKey}
          className="claw-media-swap flex min-h-0 w-full flex-1 flex-col items-center justify-center"
        >
        {submitting ? (
          <div
            aria-label={isImage ? '正在生成新图像' : '正在提交视频渲染任务'}
            className="flex w-full max-w-md flex-col items-center gap-3.5 rounded-2xl border border-primary/25 bg-card/95 p-8 text-center shadow-xs"
          >
            <Spinner className="size-6 text-primary" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                {isImage ? '正在绘制视觉作品…' : '正在提交视频渲染任务…'}
              </p>
              <p className="text-xs text-muted-foreground">
                生成完成后将原比例呈现在画布中央并同步至左侧历史栏
              </p>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-primary/15">
              <div className="h-full w-2/3 animate-pulse rounded-full bg-primary" />
            </div>
          </div>
        ) : !item ? (
          <div className="mx-auto flex w-full max-w-2xl flex-col items-center text-center">
            <div className="flex size-11 items-center justify-center rounded-2xl border border-primary/20 bg-primary/10 text-primary shadow-2xs sm:size-12">
              {isImage ? (
                <ImageIcon className="size-5" />
              ) : (
                <ClapperboardIcon className="size-5" />
              )}
            </div>
            <h2 className="mt-3 text-base font-semibold tracking-tight text-foreground sm:mt-3.5">
              {isImage ? '纯粹视觉画布，专注每一次灵感生成' : '电影级分镜画布，执导你的 AI 短片'}
            </h2>
            <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
              {isImage
                ? '在下方胶囊栏点选模型、比例与参考图，或轻点灵感卡片即刻开始创作'
                : '在下方胶囊栏设定模型、时长、运镜与首尾帧，提交后自动轮询渲染进度'}
            </p>

            {/* 3 Horizontal Clickable Inspiration Cards */}
            <div className="mt-4 grid w-full max-w-2xl grid-cols-1 gap-2.5 sm:mt-6 sm:grid-cols-3">
              {inspirations.map((sample, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onPickStarterPrompt(sample.prompt)}
                  className="claw-press group flex flex-col items-start gap-2 rounded-xl border border-border/80 bg-card/90 p-3 text-left shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/45 hover:bg-card hover:shadow-sm sm:p-3.5 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10.5px] font-medium text-primary transition-colors group-hover:bg-primary/15">
                    <SparklesIcon className="size-2.5" />
                    {sample.tag}
                  </span>
                  <p className="line-clamp-2 text-xs leading-relaxed text-foreground/85 transition-colors group-hover:text-foreground">
                    {sample.prompt}
                  </p>
                </button>
              ))}
            </div>
          </div>
        ) : isRunning ? (
          <div className="relative flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-border/80 bg-card/95 p-7 text-center shadow-xs">
            {item.kind === 'video' && (
              <div className="flex w-full items-center justify-end gap-1.5">
                {(pollingPaused || pollingTimedOut) && onResumePolling ? (
                  <button
                    type="button"
                    aria-label="恢复自动轮询"
                    title="恢复每 2 秒自动轮询任务进度"
                    onClick={() => void onResumePolling(item.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 cursor-pointer"
                  >
                    <PlayIcon className="size-3" />
                    <span>恢复轮询</span>
                  </button>
                ) : (
                  onCancelPolling && (
                    <button
                      type="button"
                      aria-label="停止自动轮询"
                      title="暂停自动轮询进度"
                      onClick={() => onCancelPolling(item.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-destructive/45 hover:text-destructive cursor-pointer"
                    >
                      <PauseCircleIcon className="size-3" />
                      <span>停止轮询</span>
                    </button>
                  )
                )}
                <button
                  type="button"
                  aria-label="刷新任务进度"
                  title="手动刷新渲染进度"
                  onClick={() => void onPollVideo(item.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/45 hover:text-primary cursor-pointer"
                >
                  <RefreshCwIcon className="size-3" />
                  <span>刷新进度</span>
                </button>
              </div>
            )}
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              {!(pollingPaused || pollingTimedOut) && (
                <Spinner className="size-4 text-primary" />
              )}
              <span>
                {pollingTimedOut
                  ? '自动轮询已超时'
                  : pollingPaused
                    ? '已暂停自动轮询'
                    : item.status === 'queued'
                      ? '排队等待算力…'
                      : item.kind === 'video'
                        ? '正在渲染视频帧…'
                        : '正在绘制图像…'}
              </span>
              <span className="font-mono text-sm text-primary tabular-nums">
                {progress}%
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={`${item.kind === 'video' ? '视频' : '图像'}任务 ${item.model} 渲染进度`}
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.max(progress, 8)}%` }}
              />
            </div>
            {pollingTimedOut && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                自动轮询已超过 10 分钟并暂停，远端任务可能仍在处理中，可点击「恢复轮询」或「刷新进度」继续查询。
              </p>
            )}
            {pollingPaused && !pollingTimedOut && (
              <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                已停止自动轮询（不会取消远端已提交任务），需要时可点击「恢复轮询」或「刷新进度」。
              </p>
            )}
            <p className="line-clamp-2 text-xs text-muted-foreground">{item.prompt}</p>
          </div>
        ) : isFailed ? (
          <div className="flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-destructive/30 bg-card p-7 text-center shadow-xs">
            <Badge variant="destructive" className="text-xs">
              {isImage ? '生图失败' : '视频生成失败'}
            </Badge>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {item.errorMessage || '远端服务返回异常，请检查模型配置后重试'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onRetryItem && (
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting}
                  onClick={() => void onRetryItem(item)}
                >
                  <RefreshCwIcon className="size-3.5" />
                  重试生成
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onReuseParams(item)}
              >
                <RotateCcwIcon className="size-3.5" />
                回填参数重试
              </Button>
            </div>
          </div>
        ) : item.kind === 'video' ? (
          <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-2 sm:gap-3">
            {playable && activeUrl ? (
              <video
                src={activeUrl}
                poster={item.thumbnailUrl}
                controls
                loop
                playsInline
                className="min-h-0 max-h-full max-w-full rounded-2xl bg-black shadow-md ring-1 ring-black/6 dark:ring-white/10"
              />
            ) : activeUrl ? (
              <button
                type="button"
                aria-label={`放大检视视频：${item.prompt}`}
                onClick={() => onInspect(item.id)}
                className="group relative flex min-h-0 max-h-full max-w-full items-center justify-center overflow-hidden rounded-2xl bg-black shadow-md ring-1 ring-black/6 dark:ring-white/10 cursor-pointer"
              >
                <img
                  src={activeUrl}
                  alt={item.prompt}
                  className="min-h-0 max-h-full max-w-full object-contain"
                />
                <span className="absolute flex size-12 items-center justify-center rounded-full border border-white/25 bg-black/60 text-white shadow-xl backdrop-blur-md transition-transform group-hover:scale-105">
                  <PlayIcon className="ml-0.5 size-5 fill-current" />
                </span>
              </button>
            ) : (
              <p className="text-xs text-muted-foreground">暂无视频预览画面</p>
            )}

            <p
              title={item.prompt}
              className="max-w-[min(100%,42rem)] shrink-0 truncate rounded-full border border-border/60 bg-background/85 px-3.5 py-1 text-[11px] text-muted-foreground shadow-2xs"
            >
              {item.prompt}
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-2 sm:gap-3">
            {activeUrl ? (
              <button
                type="button"
                title="点击打开全屏暗房检视"
                onClick={() => onInspect(item.id)}
                className="flex min-h-0 max-h-full max-w-full items-center justify-center overflow-hidden rounded-2xl bg-card shadow-md ring-1 ring-black/6 transition-shadow hover:shadow-lg dark:ring-white/10 cursor-zoom-in"
              >
                <img
                  src={activeUrl}
                  alt={item.prompt}
                  className="min-h-0 max-h-full max-w-full object-contain"
                />
              </button>
            ) : (
              <p className="text-xs text-muted-foreground">暂无可展示图像</p>
            )}

            {outputs.length > 1 && (
              <div className="flex shrink-0 items-center gap-1.5 rounded-xl border border-border/75 bg-card/90 p-1 shadow-2xs sm:p-1.5">
                {outputs.map((url, idx) => (
                  <button
                    key={`${item.id}-${idx}`}
                    type="button"
                    aria-label={`切换到第 ${idx + 1} 张`}
                    aria-pressed={idx === safeVariantIdx}
                    onClick={() => setVariantIdx(idx)}
                    className={cn(
                      'claw-press size-9 overflow-hidden rounded-lg border transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] sm:size-10 cursor-pointer',
                      idx === safeVariantIdx
                        ? 'border-primary ring-2 ring-primary/25'
                        : 'border-border/70 opacity-75 hover:opacity-100',
                    )}
                  >
                    <img
                      src={url}
                      alt={`变体 ${idx + 1}`}
                      className="size-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}

            <p
              title={item.prompt}
              className="max-w-[min(100%,42rem)] shrink-0 truncate rounded-full border border-border/60 bg-background/85 px-3.5 py-1 text-[11px] text-muted-foreground shadow-2xs"
            >
              {item.prompt}
            </p>
          </div>
        )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen && Boolean(item)}
        onOpenChange={setConfirmDeleteOpen}
        title={isImage ? '确认删除图像作品？' : '确认删除视频作品？'}
        description={
          item
            ? `删除后将永久移除「${item.prompt.slice(0, 48)}${item.prompt.length > 48 ? '…' : ''}」及其本地记录，无法恢复。`
            : '删除后无法恢复。'
        }
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (item) {
            await onDelete(item.id);
          }
        }}
      />
    </>
  );
}
