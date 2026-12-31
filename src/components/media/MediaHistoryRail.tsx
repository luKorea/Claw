import { useMemo, useState } from 'react';
import {
  AlertCircleIcon,
  FilmIcon,
  ImageIcon,
  PanelLeftCloseIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';

import type { MediaGeneration, MediaKind } from '@/types/media';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';

import {
  formatMediaTime,
  prioritizeActiveMediaItems,
  type MediaStatusFilter,
} from './media-studio-helpers';

const FILTER_OPTIONS: readonly { id: MediaStatusFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'succeeded', label: '已完成' },
  { id: 'active', label: '生成中' },
];

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|mkv|avi)(?:[?#].*)?$/i;

function isLikelyVideoUrl(url: string | undefined): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('data:video/')) return true;
  return VIDEO_EXT_RE.test(trimmed);
}

export interface MediaHistoryRailProps {
  activeTab: MediaKind;
  items: MediaGeneration[];
  imageTotalCount: number;
  videoTotalCount: number;
  activeVideoCount: number;
  selectedItemId: string | null;
  isDraftBlank: boolean;
  statusFilter: MediaStatusFilter;
  onChangeTab: (tab: MediaKind) => void;
  onCollapse: () => void;
  onNewDraft: () => void;
  onChangeStatusFilter: (filter: MediaStatusFilter) => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => Promise<void> | void;
}

/**
 * 248px 可折叠媒体创作历史侧栏（与 Chat Sidebar 保持完全一致的宽度、背景色阶与顶栏高度）：
 * - 顶部 52px：生图 / 生视频双模态分段切换 + 收起侧栏按钮
 * - 主操作：`+ 新建创作` 一键进入空白灵感画布并聚焦输入框
 * - 紧凑三态筛选 + 48×48 微缩图横向历史条目列表
 */
export function MediaHistoryRail({
  activeTab,
  items,
  imageTotalCount,
  videoTotalCount,
  activeVideoCount,
  selectedItemId,
  isDraftBlank,
  statusFilter,
  onChangeTab,
  onCollapse,
  onNewDraft,
  onChangeStatusFilter,
  onSelect,
  onDelete,
}: MediaHistoryRailProps) {
  const ordered = useMemo(() => prioritizeActiveMediaItems(items), [items]);
  const [pendingDeleteItem, setPendingDeleteItem] = useState<MediaGeneration | null>(null);
  const [brokenPreviewIds, setBrokenPreviewIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isImage = activeTab === 'image';
  const activeFilterIndex = Math.max(
    0,
    FILTER_OPTIONS.findIndex((opt) => opt.id === statusFilter),
  );

  return (
    <aside
      aria-label={isImage ? '生图历史列表' : '视频历史列表'}
      className="flex h-full w-[248px] shrink-0 flex-col border-r border-border/80 bg-sidebar text-sidebar-foreground"
    >
      {/* Top 52px Header aligned with Right 52px Studio Header & Chat Sidebar */}
      <div className="flex h-[52px] shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5">
        <div
          role="tablist"
          aria-label="视觉创作模式切换"
          className="relative isolate grid min-w-0 flex-1 grid-cols-2 items-center rounded-lg bg-muted/65 p-0.5"
        >
          {/* 60fps GPU-accelerated sliding active pill */}
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-background shadow-2xs ring-1 ring-black/[0.04] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated dark:ring-white/10',
              isImage ? 'translate-x-0' : 'translate-x-full',
            )}
          />

          <button
            type="button"
            role="tab"
            aria-selected={isImage}
            onClick={() => onChangeTab('image')}
            className={cn(
              'claw-press relative z-10 inline-flex h-7 min-w-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors duration-150 cursor-pointer',
              isImage
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className="truncate whitespace-nowrap">AI 生图</span>
            <span
              className={cn(
                'shrink-0 rounded px-1 py-0.2 font-mono text-[10px] tabular-nums transition-colors duration-150',
                isImage
                  ? 'bg-muted text-foreground/80'
                  : 'bg-muted/80 text-muted-foreground',
              )}
            >
              {imageTotalCount}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={!isImage}
            onClick={() => onChangeTab('video')}
            className={cn(
              'claw-press relative z-10 inline-flex h-7 min-w-0 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium transition-colors duration-150 cursor-pointer',
              !isImage
                ? 'text-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className="truncate whitespace-nowrap">AI 生视频</span>
            {activeVideoCount > 0 ? (
              <span
                aria-label="有视频任务运行中"
                title={`${activeVideoCount} 个视频渲染中`}
                className="inline-flex shrink-0 items-center gap-1 rounded bg-primary/12 px-1 py-0.2 font-mono text-[10px] font-medium text-primary tabular-nums"
              >
                <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                <span>{activeVideoCount}</span>
              </span>
            ) : (
              <span
                className={cn(
                  'shrink-0 rounded px-1 py-0.2 font-mono text-[10px] tabular-nums transition-colors duration-150',
                  !isImage
                    ? 'bg-muted text-foreground/80'
                    : 'bg-muted/80 text-muted-foreground',
                )}
              >
                {videoTotalCount}
              </span>
            )}
          </button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="收起侧栏"
          onClick={onCollapse}
          className="claw-press size-7 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <PanelLeftCloseIcon className="size-4" />
        </Button>
      </div>

      {/* Primary New Draft Button */}
      <div className="px-3 pt-3 pb-1.5">
        <Button
          type="button"
          onClick={onNewDraft}
          className="claw-press h-9 w-full justify-center gap-1.5 rounded-lg bg-primary font-medium text-primary-foreground shadow-2xs transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-primary/90 hover:shadow-xs"
        >
          <PlusIcon className="size-4" strokeWidth={2.2} />
          <span>新建创作</span>
        </Button>
      </div>

      {/* Compact 3-Pill Status Filter */}
      <div className="px-3 py-1.5">
        <div
          role="group"
          aria-label="状态筛选"
          className="relative isolate grid grid-cols-3 rounded-lg bg-muted/55 p-0.5"
        >
          {/* 60fps GPU-accelerated 3-column sliding status pill */}
          <span
            aria-hidden="true"
            style={{ transform: `translate3d(${activeFilterIndex * 100}%, 0, 0)` }}
            className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-background shadow-2xs ring-1 ring-black/[0.04] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated dark:ring-white/10"
          />

          {FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeStatusFilter(opt.id)}
                className={cn(
                  'claw-press relative z-10 h-6 rounded-md text-[11px] font-medium transition-colors duration-150 cursor-pointer',
                  active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Compact Horizontal History List */}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 pt-1.5 pb-3">
        {ordered.length === 0 ? (
          <div
            key={`${activeTab}-${statusFilter}-empty`}
            className="claw-panel-enter mx-1 mt-2 flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-background/40 px-3 py-8 text-center"
          >
            {isImage ? (
              <ImageIcon className="size-4.5 text-muted-foreground/55" />
            ) : (
              <FilmIcon className="size-4.5 text-muted-foreground/55" />
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              暂无历史{isImage ? '图像' : '视频'}记录
            </p>
          </div>
        ) : (
          ordered.map((item) => {
            const selected = !isDraftBlank && item.id === selectedItemId;
            const imageCandidate =
              item.kind === 'video'
                ? [item.thumbnailUrl, item.sourceImageUrl].find(
                    (url) => Boolean(url) && !isLikelyVideoUrl(url),
                  )
                : item.thumbnailUrl ?? item.outputUrls[0] ?? item.sourceImageUrl;
            const videoCandidate =
              item.kind === 'video'
                ? item.outputUrls.find((url) => Boolean(url))
                : undefined;
            const previewBroken = brokenPreviewIds.has(item.id);
            const isRunning = item.status === 'queued' || item.status === 'running';
            const isFailed = item.status === 'failed';
            const progress = Math.min(100, Math.max(0, Math.round(item.progress)));
            const markPreviewBroken = () => {
              setBrokenPreviewIds((prev) => {
                if (prev.has(item.id)) return prev;
                const next = new Set(prev);
                next.add(item.id);
                return next;
              });
            };

            return (
              <article
                key={item.id}
                className={cn(
                  'claw-press group relative flex items-center gap-2.5 rounded-xl border p-2 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  selected
                    ? 'border-primary/40 bg-background text-foreground shadow-xs dark:border-primary/45 dark:bg-surface-elevated'
                    : 'border-transparent text-sidebar-foreground/90 hover:border-border/60 hover:bg-background/65 hover:shadow-2xs dark:hover:border-white/[0.06] dark:hover:bg-white/[0.04]',
                )}
              >
                <button
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer focus-visible:outline-none"
                >
                  {/* 48x48 Preview Tile */}
                  <div
                    className={cn(
                      'relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/60 transition-colors duration-200 dark:bg-surface-subtle',
                      selected
                        ? 'border-primary/25 dark:border-primary/30'
                        : 'border-black/[0.07] dark:border-white/10',
                    )}
                  >
                    {isRunning ? (
                      <div className="flex flex-col items-center justify-center gap-0.5">
                        <Spinner className="size-3.5 text-primary" />
                        <span className="font-mono text-[9px] font-medium text-primary tabular-nums">
                          {progress}%
                        </span>
                      </div>
                    ) : isFailed ? (
                      <AlertCircleIcon className="size-4 text-rose-500" />
                    ) : imageCandidate && !previewBroken ? (
                      <>
                        <img
                          src={imageCandidate}
                          alt=""
                          onError={markPreviewBroken}
                          className="h-full w-full object-cover transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.04]"
                        />
                        {item.kind === 'video' && (
                          <span className="pointer-events-none absolute right-1 bottom-1 flex size-4 items-center justify-center rounded-full bg-black/70 text-white">
                            <PlayIcon className="ml-0.5 size-2.5 fill-current" />
                          </span>
                        )}
                      </>
                    ) : videoCandidate && !previewBroken ? (
                      <>
                        <video
                          src={videoCandidate}
                          muted
                          playsInline
                          preload="metadata"
                          onError={markPreviewBroken}
                          className="h-full w-full object-cover"
                        />
                        <span className="pointer-events-none absolute right-1 bottom-1 flex size-4 items-center justify-center rounded-full bg-black/70 text-white">
                          <PlayIcon className="ml-0.5 size-2.5 fill-current" />
                        </span>
                      </>
                    ) : item.kind === 'video' ? (
                      <FilmIcon className="size-4 text-muted-foreground/75" />
                    ) : (
                      <ImageIcon className="size-4 text-muted-foreground/75" />
                    )}
                  </div>

                  {/* Middle Compact Prompt + Mono Metadata */}
                  <div className="min-w-0 flex-1 space-y-1 pr-5">
                    <p
                      className="truncate text-xs font-medium text-foreground"
                      title={`${item.prompt} · ${formatMediaTime(item.createdAt)}`}
                    >
                      {item.prompt}
                    </p>
                    <div className="flex items-center justify-between gap-1.5 font-mono text-[10.5px] text-muted-foreground tabular-nums">
                      <span className="min-w-0 truncate">{item.model}</span>
                      <span className="shrink-0 text-[10px] opacity-80">
                        {item.aspectRatio}
                      </span>
                    </div>
                    {isRunning && (
                      <div className="h-0.5 w-full overflow-hidden rounded-full bg-primary/15">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-500"
                          style={{ width: `${Math.max(progress, 10)}%` }}
                        />
                      </div>
                    )}
                  </div>
                </button>

                {/* Hover-only Quick Delete */}
                <button
                  type="button"
                  aria-label={`删除历史记录：${item.prompt}`}
                  title="删除"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingDeleteItem(item);
                  }}
                  className="claw-press absolute top-2 right-1.5 flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-all duration-150 hover:bg-destructive/12 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                >
                  <Trash2Icon className="size-3.5" />
                </button>
              </article>
            );
          })
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteItem)}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteItem(null);
        }}
        title={pendingDeleteItem?.kind === 'video' ? '确认删除视频记录？' : '确认删除图像记录？'}
        description={
          pendingDeleteItem
            ? `删除后将永久移除「${pendingDeleteItem.prompt.slice(0, 48)}${pendingDeleteItem.prompt.length > 48 ? '…' : ''}」的历史记录，无法恢复。`
            : '删除后无法恢复。'
        }
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (pendingDeleteItem) {
            await onDelete(pendingDeleteItem.id);
            setPendingDeleteItem(null);
          }
        }}
      />
    </aside>
  );
}
