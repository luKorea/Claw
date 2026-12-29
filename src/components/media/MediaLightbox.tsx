import { useEffect, useRef, useState } from 'react';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FilmIcon,
  ImagePlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  Trash2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from 'lucide-react';

import type { MediaGeneration } from '@/types/media';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';

import {
  buildMediaFilename,
  formatMediaTime,
  isPlayableVideoUrl,
} from './media-studio-helpers';

export interface MediaLightboxProps {
  item: MediaGeneration | null;
  hasPrevItem?: boolean;
  hasNextItem?: boolean;
  galleryIndex?: number;
  galleryTotal?: number;
  onPrevItem?: () => void;
  onNextItem?: () => void;
  onClose: () => void;
  onHandoffToVideo: (url: string, prompt: string) => void;
  onReuseParams: (item: MediaGeneration) => void;
  onRetryItem?: (item: MediaGeneration) => Promise<void> | void;
  onUseAsReference?: (url: string) => void;
  onDownload: (url: string, suggestedName: string) => Promise<void> | void;
  onCopyPrompt: (prompt: string) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
}

const MODE_LABELS: Record<MediaGeneration['mode'], string> = {
  t2i: '文生图',
  i2i: '图生图',
  t2v: '文生视频',
  i2v: '首尾帧图生视频',
};

const STATUS_LABELS: Record<MediaGeneration['status'], string> = {
  queued: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
};

/**
 * 电影级双栏分屏作品检视弹窗：
 * 左侧 65% 纯黑暗房预览舞台（支持图片缩放与多变体胶片条 / 原生视频循环播放），
 * 右侧 35% 元数据与快捷流转操作（以此图生视频 / 做同款 / 设为参考图 / 下载 / 复制 / 删除）。
 */
export function MediaLightbox({
  item,
  hasPrevItem = false,
  hasNextItem = false,
  galleryIndex,
  galleryTotal = 0,
  onPrevItem,
  onNextItem,
  onClose,
  onHandoffToVideo,
  onReuseParams,
  onRetryItem,
  onUseAsReference,
  onDownload,
  onCopyPrompt,
  onDelete,
}: MediaLightboxProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [zoomDims, setZoomDims] = useState<{ width: number; height: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const enterLastVariantRef = useRef(false);

  const urls = item
    ? item.outputUrls.length > 0
      ? item.outputUrls
      : item.thumbnailUrl
        ? [item.thumbnailUrl]
        : []
    : [];
  const urlsLength = urls.length;

  useEffect(() => {
    if (enterLastVariantRef.current && urlsLength > 0) {
      enterLastVariantRef.current = false;
      setActiveIndex(urlsLength - 1);
    } else {
      enterLastVariantRef.current = false;
      setActiveIndex(0);
    }
    setZoomed(false);
    setZoomDims(null);
    setCopied(false);
    setDownloading(false);
    setConfirmDeleteOpen(false);
  }, [item?.id, urlsLength]);

  const safeIndex = Math.min(activeIndex, Math.max(0, urlsLength - 1));
  const canPrevVariant = safeIndex > 0;
  const canNextVariant = safeIndex < urlsLength - 1;
  const canGoPrev = canPrevVariant || Boolean(hasPrevItem && onPrevItem);
  const canGoNext = canNextVariant || Boolean(hasNextItem && onNextItem);
  const showNavControls =
    urlsLength > 1 || Boolean(hasPrevItem) || Boolean(hasNextItem) || galleryTotal > 1;

  const goPrev = () => {
    if (canPrevVariant) {
      setActiveIndex(safeIndex - 1);
      setZoomed(false);
      setZoomDims(null);
      return;
    }
    if (hasPrevItem && onPrevItem) {
      enterLastVariantRef.current = true;
      setZoomed(false);
      setZoomDims(null);
      onPrevItem();
    }
  };

  const goNext = () => {
    if (canNextVariant) {
      setActiveIndex(safeIndex + 1);
      setZoomed(false);
      setZoomDims(null);
      return;
    }
    if (hasNextItem && onNextItem) {
      enterLastVariantRef.current = false;
      setZoomed(false);
      setZoomDims(null);
      onNextItem();
    }
  };

  // 键盘 ← / → 在多变体及画廊上一项/下一项间切换（边界自动停驻），Esc 关闭检视弹窗
  useEffect(() => {
    if (!item || confirmDeleteOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft' && showNavControls) {
        e.preventDefault();
        if (canPrevVariant) {
          setActiveIndex(safeIndex - 1);
          setZoomed(false);
          setZoomDims(null);
        } else if (hasPrevItem && onPrevItem) {
          enterLastVariantRef.current = true;
          setZoomed(false);
          setZoomDims(null);
          onPrevItem();
        }
      } else if (e.key === 'ArrowRight' && showNavControls) {
        e.preventDefault();
        if (canNextVariant) {
          setActiveIndex(safeIndex + 1);
          setZoomed(false);
          setZoomDims(null);
        } else if (hasNextItem && onNextItem) {
          enterLastVariantRef.current = false;
          setZoomed(false);
          setZoomDims(null);
          onNextItem();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    canNextVariant,
    canPrevVariant,
    confirmDeleteOpen,
    hasNextItem,
    hasPrevItem,
    item,
    onClose,
    onNextItem,
    onPrevItem,
    safeIndex,
    showNavControls,
  ]);

  // 进入放大模式后自动将滚动条定位到画面中心，且可自由滚至顶部与左侧边缘无裁切
  useEffect(() => {
    if (!zoomed) return;
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    const frameId = window.requestAnimationFrame(() => {
      viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2);
      viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / 2);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [zoomed, activeIndex]);

  if (!item) return null;

  const activeUrl = urls[safeIndex] ?? item.thumbnailUrl ?? '';
  const isVideo = item.kind === 'video';
  const playableVideo = isVideo && isPlayableVideoUrl(activeUrl);

  const toggleZoom = () => {
    if (isVideo) return;
    if (zoomed) {
      setZoomed(false);
      setZoomDims(null);
      return;
    }
    const el = imgRef.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      setZoomDims({
        width: Math.round(el.clientWidth * 1.65),
        height: Math.round(el.clientHeight * 1.65),
      });
    } else {
      setZoomDims(null);
    }
    setZoomed(true);
  };

  const handleCopy = async () => {
    await onCopyPrompt(item.prompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = async () => {
    if (!activeUrl || downloading) return;
    setDownloading(true);
    try {
      await onDownload(activeUrl, buildMediaFilename(item, safeIndex));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <Dialog
        open={Boolean(item)}
        onOpenChange={(open) => {
          if (!open && !confirmDeleteOpen) onClose();
        }}
      >
        <DialogContent
          aria-label="媒体作品详情检视"
          className={cn(
            'max-h-[90vh] w-[94vw] max-w-5xl gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-5xl',
            '[&>[data-slot=dialog-close]]:top-3.5 [&>[data-slot=dialog-close]]:right-3.5 [&>[data-slot=dialog-close]]:z-20 [&>[data-slot=dialog-close]]:flex [&>[data-slot=dialog-close]]:size-8 [&>[data-slot=dialog-close]]:items-center [&>[data-slot=dialog-close]]:justify-center [&>[data-slot=dialog-close]]:rounded-full [&>[data-slot=dialog-close]]:bg-muted/70 [&>[data-slot=dialog-close]]:text-foreground [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]]:hover:bg-muted',
            '[&>button]:top-3.5 [&>button]:right-3.5 [&>button]:z-20 [&>button]:flex [&>button]:size-8 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-full [&>button]:bg-muted/70 [&>button]:text-foreground [&>button]:opacity-100 [&>button]:hover:bg-muted',
            'max-md:[&>[data-slot=dialog-close]]:border max-md:[&>[data-slot=dialog-close]]:border-white/20 max-md:[&>[data-slot=dialog-close]]:bg-black/70 max-md:[&>[data-slot=dialog-close]]:text-white max-md:[&>[data-slot=dialog-close]]:hover:bg-neutral-900',
            'max-md:[&>button]:border max-md:[&>button]:border-white/20 max-md:[&>button]:bg-black/70 max-md:[&>button]:text-white max-md:[&>button]:hover:bg-neutral-900',
            zoomed &&
              '[&>[data-slot=dialog-close]]:border [&>[data-slot=dialog-close]]:border-white/20 [&>[data-slot=dialog-close]]:bg-black/70 [&>[data-slot=dialog-close]]:text-white [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]]:hover:bg-neutral-900 [&>button]:border [&>button]:border-white/20 [&>button]:bg-black/70 [&>button]:text-white [&>button]:opacity-100 [&>button]:hover:bg-neutral-900',
          )}
        >
          <DialogTitle className="sr-only">
            {isVideo ? '视频作品检视' : '图片作品检视'}
          </DialogTitle>
          <DialogDescription className="sr-only">{item.prompt}</DialogDescription>

          <div className="flex max-h-[90vh] min-h-0 flex-col md:flex-row">
            {/* Left ~65% Obsidian Darkroom Preview Stage */}
            <div className="relative flex min-h-[280px] min-w-0 flex-1 flex-col items-center justify-center overflow-hidden bg-neutral-950 p-4 md:min-h-[420px] md:p-5 lg:min-h-[540px]">
              {activeUrl ? (
                playableVideo ? (
                  <div className="relative flex max-h-[70vh] min-h-0 w-full flex-1 items-center justify-center">
                    <video
                      key={`${item.id}-${safeIndex}`}
                      src={activeUrl}
                      poster={item.thumbnailUrl}
                      controls
                      autoPlay
                      loop
                      playsInline
                      className="claw-media-swap max-h-[70vh] max-w-full rounded-xl shadow-2xl"
                    />
                  </div>
                ) : (
                  <div className="relative flex max-h-[70vh] min-h-0 w-full flex-1 flex-col overflow-hidden">
                    <div
                      ref={scrollViewportRef}
                      key={`${item.id}-${safeIndex}`}
                      data-testid="lightbox-image-viewport"
                      className={cn(
                        'claw-media-swap relative h-full min-h-0 w-full flex-1',
                        zoomed
                          ? 'overflow-auto'
                          : 'flex items-center justify-center overflow-hidden',
                      )}
                    >
                      {zoomed ? (
                        <div className="flex min-h-full min-w-full p-4">
                          <img
                            ref={imgRef}
                            src={activeUrl}
                            alt={item.prompt}
                            onClick={toggleZoom}
                            style={
                              zoomDims
                                ? {
                                    width: `${zoomDims.width}px`,
                                    height: `${zoomDims.height}px`,
                                  }
                                : undefined
                            }
                            className={cn(
                              'm-auto block max-h-none max-w-none shrink-0 rounded-xl shadow-2xl cursor-zoom-out',
                              !zoomDims && 'w-[155%] h-auto',
                            )}
                          />
                        </div>
                      ) : (
                        <img
                          ref={imgRef}
                          src={activeUrl}
                          alt={item.prompt}
                          onClick={toggleZoom}
                          className={cn(
                            'max-h-[68vh] max-w-full rounded-xl object-contain shadow-2xl transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                            !isVideo && 'cursor-zoom-in',
                          )}
                        />
                      )}
                    </div>

                    {!isVideo && (
                      <button
                        type="button"
                        aria-label={zoomed ? '还原画面' : '放大画面'}
                        title={zoomed ? '还原画面' : '放大查看细节'}
                        onClick={toggleZoom}
                        className="claw-press absolute top-2 left-2 z-10 flex size-8 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/90 backdrop-blur-md transition-colors hover:bg-neutral-900 hover:text-white cursor-pointer"
                      >
                        {zoomed ? (
                          <ZoomOutIcon className="size-4" />
                        ) : (
                          <ZoomInIcon className="size-4" />
                        )}
                      </button>
                    )}

                    {isVideo && (
                      <div className="pointer-events-none absolute bottom-3 left-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-2.5 py-1 text-[11px] font-medium text-neutral-100 shadow-sm backdrop-blur-md">
                        <FilmIcon className="size-3 text-primary" />
                        <span className="font-mono tabular-nums">
                          静态分镜预览 · {item.durationSecs ?? 5}s · {item.resolution}
                        </span>
                      </div>
                    )}
                  </div>
                )
              ) : (
                <div className="text-sm text-neutral-400">暂无可预览媒体内容</div>
              )}

              {/* Prev / Next Navigation Controls (multi-variant & gallery item navigation, boundary disabled) */}
              {showNavControls && (
                <>
                  <button
                    type="button"
                    disabled={!canGoPrev}
                    aria-label="上一张"
                    title={
                      canPrevVariant
                        ? '上一张变体 (←)'
                        : hasPrevItem
                          ? '上一张作品 (←)'
                          : '已是第一张'
                    }
                    onClick={goPrev}
                    className="claw-press absolute top-1/2 left-3 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/90 shadow-md backdrop-blur-md transition-all hover:bg-neutral-900 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-black/70 cursor-pointer"
                  >
                    <ChevronLeftIcon className="size-4.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!canGoNext}
                    aria-label="下一张"
                    title={
                      canNextVariant
                        ? '下一张变体 (→)'
                        : hasNextItem
                          ? '下一张作品 (→)'
                          : '已是最后一张'
                    }
                    onClick={goNext}
                    className="claw-press absolute top-1/2 right-3 z-10 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/90 shadow-md backdrop-blur-md transition-all hover:bg-neutral-900 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-black/70 cursor-pointer"
                  >
                    <ChevronRightIcon className="size-4.5" />
                  </button>
                </>
              )}

              {/* Bottom Multi-output Filmstrip & Gallery Counter */}
              {(urls.length > 1 || galleryTotal > 1) && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/8 px-3 py-2 backdrop-blur-md">
                  {urls.length > 1 && (
                    <>
                      {urls.map((url, idx) => (
                        <button
                          key={`${item.id}-${idx}`}
                          type="button"
                          aria-label={`切换到第 ${idx + 1} 张`}
                          onClick={() => {
                            setActiveIndex(idx);
                            setZoomed(false);
                            setZoomDims(null);
                          }}
                          className={cn(
                            'claw-press relative size-12 overflow-hidden rounded-lg border-2 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] cursor-pointer',
                            idx === safeIndex
                              ? 'border-primary ring-2 ring-primary/40'
                              : 'border-transparent opacity-65 hover:opacity-100',
                          )}
                        >
                          <img
                            src={url}
                            alt={`变体 ${idx + 1}`}
                            className="size-full object-cover"
                          />
                        </button>
                      ))}
                      <span className="pl-1 font-mono text-[11px] text-neutral-300 tabular-nums">
                        {safeIndex + 1} / {urls.length}
                      </span>
                    </>
                  )}

                  {galleryTotal > 1 && galleryIndex !== undefined && (
                    <div
                      className={cn(
                        'flex items-center gap-1.5 font-mono text-[11px] text-neutral-300 tabular-nums',
                        urls.length > 1 && 'border-l border-white/15 pl-2.5',
                      )}
                    >
                      <button
                        type="button"
                        disabled={!hasPrevItem || !onPrevItem}
                        aria-label="上一项作品"
                        title="切换到上一项作品"
                        onClick={() => {
                          if (!hasPrevItem || !onPrevItem) return;
                          enterLastVariantRef.current = false;
                          setZoomed(false);
                          setZoomDims(null);
                          onPrevItem();
                        }}
                        className="flex size-5 items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-white/12 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronLeftIcon className="size-3.5" />
                      </button>
                      <span>
                        作品 {galleryIndex + 1} / {galleryTotal}
                      </span>
                      <button
                        type="button"
                        disabled={!hasNextItem || !onNextItem}
                        aria-label="下一项作品"
                        title="切换到下一项作品"
                        onClick={() => {
                          if (!hasNextItem || !onNextItem) return;
                          enterLastVariantRef.current = false;
                          setZoomed(false);
                          setZoomDims(null);
                          onNextItem();
                        }}
                        className="flex size-5 items-center justify-center rounded-md text-neutral-300 transition-colors hover:bg-white/12 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer"
                      >
                        <ChevronRightIcon className="size-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

          {/* Right ~35% Metadata & Actions Panel */}
          <aside className="flex min-h-0 w-full shrink-0 flex-col justify-between overflow-hidden border-t bg-background p-4 md:w-[336px] md:border-t-0 md:border-l md:p-5 lg:w-[344px]">
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-1">
              <div className="flex min-h-7 flex-wrap items-center gap-2 pr-9">
                <Badge variant="secondary" className="text-[11px]">
                  {MODE_LABELS[item.mode]}
                </Badge>
                <Badge
                  variant={item.status === 'failed' ? 'destructive' : 'outline'}
                  className="text-[11px]"
                >
                  {STATUS_LABELS[item.status]}
                </Badge>
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                  {formatMediaTime(item.createdAt)}
                </span>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  {isVideo ? '分镜提示词' : '画面描述'}
                </p>
                <p className="max-h-36 overflow-y-auto rounded-xl border bg-surface-subtle/70 p-3 text-xs leading-relaxed text-foreground">
                  {item.prompt}
                </p>
              </div>

              {item.negativePrompt && (
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    反向提示词
                  </p>
                  <p className="rounded-xl border border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    {item.negativePrompt}
                  </p>
                </div>
              )}

              {item.errorMessage && (
                <div className="rounded-xl border border-destructive/40 bg-destructive/8 px-3 py-2 text-xs text-destructive">
                  {item.errorMessage}
                </div>
              )}

              <dl className="grid grid-cols-2 gap-2.5 rounded-xl border bg-surface-subtle/50 p-3 text-xs">
                <div>
                  <dt className="text-[10px] text-muted-foreground">模型</dt>
                  <dd className="mt-0.5 truncate font-mono font-medium" title={item.model}>
                    {item.model}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] text-muted-foreground">服务商</dt>
                  <dd className="mt-0.5 truncate font-medium">{item.provider}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-muted-foreground">画面比例</dt>
                  <dd className="mt-0.5 font-mono tabular-nums">{item.aspectRatio}</dd>
                </div>
                <div>
                  <dt className="text-[10px] text-muted-foreground">输出规格</dt>
                  <dd className="mt-0.5 font-mono tabular-nums">
                    {item.resolution}
                    {isVideo && item.durationSecs ? ` · ${item.durationSecs}s` : ''}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="mt-5 space-y-2 border-t pt-4">
              {item.status === 'failed' && onRetryItem && (
                <Button
                  type="button"
                  className="w-full rounded-xl"
                  onClick={() => {
                    void onRetryItem(item);
                    onClose();
                  }}
                >
                  <RefreshCwIcon className="size-4" />
                  重试生成
                </Button>
              )}

              {!isVideo && activeUrl && (
                <Button
                  type="button"
                  className="w-full rounded-xl"
                  onClick={() => {
                    onHandoffToVideo(activeUrl, item.prompt);
                    onClose();
                  }}
                >
                  <FilmIcon className="size-4" />
                  以此图生视频
                </Button>
              )}

              <div className={cn('grid gap-2', !isVideo && activeUrl && onUseAsReference ? 'grid-cols-2' : 'grid-cols-1')}>
                <Button
                  type="button"
                  variant={isVideo ? 'default' : 'outline'}
                  size="sm"
                  className="w-full rounded-xl"
                  onClick={() => {
                    onReuseParams(item);
                    onClose();
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                  做同款
                </Button>

                {!isVideo && activeUrl && onUseAsReference && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full rounded-xl"
                    onClick={() => {
                      onUseAsReference(activeUrl);
                      onClose();
                    }}
                  >
                    <ImagePlusIcon className="size-3.5" />
                    设为参考图
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-xl"
                  disabled={!activeUrl || downloading}
                  onClick={() => void handleDownload()}
                >
                  <DownloadIcon className="size-3.5" />
                  {downloading ? '保存中…' : '下载保存'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-xl"
                  onClick={() => void handleCopy()}
                >
                  {copied ? (
                    <CheckIcon className="size-3.5 text-emerald-600" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                  {copied ? '已复制' : '复制提示词'}
                </Button>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full rounded-xl text-muted-foreground hover:text-destructive"
                onClick={() => setConfirmDeleteOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
                删除该作品
              </Button>
            </div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>

    <ConfirmDialog
      open={confirmDeleteOpen}
      onOpenChange={setConfirmDeleteOpen}
      title={isVideo ? '确认删除视频作品？' : '确认删除图像作品？'}
      description={`删除后将永久移除「${item.prompt.slice(0, 48)}${item.prompt.length > 48 ? '…' : ''}」及其本地记录，无法恢复。`}
      confirmText="删除"
      destructive
      onConfirm={async () => {
        await onDelete(item.id);
        onClose();
      }}
    />
  </>
  );
}
