import {
  ArrowLeftRightIcon,
  ClipboardIcon,
  FrameIcon,
  ImagePlusIcon,
  UploadIcon,
} from 'lucide-react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

import { PILL_ACTIVE_CLASS, PILL_BASE_CLASS } from './helpers';
import type { GalleryImageOption, MediaImageSlot, VideoFrameTarget } from './types';

export interface MediaSourcePickerPopoverProps {
  mode: 'image' | 'video';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceImageDataUrl: string | null;
  firstFrameDataUrl: string | null;
  lastFrameDataUrl: string | null;
  videoPickerTarget: VideoFrameTarget;
  onChangeVideoPickerTarget: (target: VideoFrameTarget) => void;
  showVideoFrameTray: boolean;
  onToggleVideoFrameTray: () => void;
  onSwapVideoFrames: () => void;
  onRemoveSourceImage: () => void;
  sourceClipboardBusy: boolean;
  fetchingImageUrl: boolean;
  sourceClipboardHint: string | null;
  recentGalleryImages: readonly GalleryImageOption[];
  onReadClipboardForSlot: (slot: MediaImageSlot) => Promise<void>;
  onPickLocalFile: (slot: MediaImageSlot) => void;
  onSelectGalleryImage: (entry: GalleryImageOption, slot: MediaImageSlot) => void;
}

/**
 * 多来源参考图 / 视频首尾帧选择 Popover 胶囊：
 * 统一支持剪贴板读取、本地文件选择、历史画廊缩略图直选，以及视频首尾帧槽位切换与互换。
 */
export function MediaSourcePickerPopover({
  mode,
  open,
  onOpenChange,
  sourceImageDataUrl,
  firstFrameDataUrl,
  lastFrameDataUrl,
  videoPickerTarget,
  onChangeVideoPickerTarget,
  showVideoFrameTray,
  onToggleVideoFrameTray,
  onSwapVideoFrames,
  onRemoveSourceImage,
  sourceClipboardBusy,
  fetchingImageUrl,
  sourceClipboardHint,
  recentGalleryImages,
  onReadClipboardForSlot,
  onPickLocalFile,
  onSelectGalleryImage,
}: MediaSourcePickerPopoverProps) {
  const isVideoMode = mode === 'video';
  const activeSlot: MediaImageSlot = isVideoMode ? videoPickerTarget : 'image';
  const hasActiveMedia = isVideoMode
    ? Boolean(firstFrameDataUrl || lastFrameDataUrl)
    : Boolean(sourceImageDataUrl);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-pressed={hasActiveMedia || open}
          className={cn(PILL_BASE_CLASS, hasActiveMedia && PILL_ACTIVE_CLASS)}
        >
          {isVideoMode ? (
            <>
              <FrameIcon className="size-3.5" />
              <span>首尾帧</span>
            </>
          ) : (
            <>
              <ImagePlusIcon className="size-3.5" />
              <span>参考图</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        data-testid="media-ref-source-popover"
        align="start"
        side="top"
        sideOffset={8}
        className="w-80 rounded-xl p-3"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground/90 text-xs font-semibold">
              {isVideoMode ? '选择首尾帧来源' : '选择参考图来源'}
            </span>
            {!isVideoMode && sourceImageDataUrl && (
              <button
                type="button"
                onClick={() => {
                  onRemoveSourceImage();
                  onOpenChange(false);
                }}
                className="text-muted-foreground hover:text-destructive cursor-pointer text-[11px]"
              >
                移除当前参考图
              </button>
            )}
          </div>

          {isVideoMode && (
            <div className="bg-muted/55 grid grid-cols-2 gap-1 rounded-lg p-0.5">
              <button
                type="button"
                aria-pressed={videoPickerTarget === 'first'}
                onClick={() => onChangeVideoPickerTarget('first')}
                className={cn(
                  'claw-press flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors',
                  videoPickerTarget === 'first'
                    ? 'bg-background text-foreground dark:bg-surface-elevated shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>首帧</span>
                {firstFrameDataUrl && <span className="bg-primary size-1.5 rounded-full" />}
              </button>
              <button
                type="button"
                aria-pressed={videoPickerTarget === 'last'}
                onClick={() => onChangeVideoPickerTarget('last')}
                className={cn(
                  'claw-press flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors',
                  videoPickerTarget === 'last'
                    ? 'bg-background text-foreground dark:bg-surface-elevated shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>尾帧（可选）</span>
                {lastFrameDataUrl && <span className="bg-primary size-1.5 rounded-full" />}
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={sourceClipboardBusy || fetchingImageUrl}
              onClick={() => void onReadClipboardForSlot(activeSlot)}
              className="claw-press border-border/80 bg-muted/30 hover:border-primary/45 hover:bg-primary/6 flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border p-2.5 text-left transition-colors disabled:opacity-60"
            >
              <span className="bg-primary/12 text-primary flex size-7 items-center justify-center rounded-lg">
                {sourceClipboardBusy || fetchingImageUrl ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <ClipboardIcon className="size-3.5" />
                )}
              </span>
              <span className="text-foreground text-xs font-medium">从剪贴板读取图片</span>
              <span className="text-muted-foreground text-[10.5px]">截图、图片文件或链接</span>
            </button>

            <button
              type="button"
              aria-label={isVideoMode ? undefined : '上传参考图'}
              onClick={() => {
                onOpenChange(false);
                onPickLocalFile(activeSlot);
              }}
              className="claw-press border-border/80 bg-muted/30 hover:border-primary/45 hover:bg-primary/6 flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border p-2.5 text-left transition-colors"
            >
              <span className="bg-muted text-foreground/85 flex size-7 items-center justify-center rounded-lg">
                <UploadIcon className="size-3.5" />
              </span>
              <span className="text-foreground text-xs font-medium">从本地选择图片</span>
              <span className="text-muted-foreground text-[10.5px]">PNG / JPG / WebP</span>
            </button>
          </div>

          {sourceClipboardHint && (
            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              {sourceClipboardHint}
            </p>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground text-[11px] font-medium">从历史画廊选用</span>
              {recentGalleryImages.length > 0 && (
                <span className="text-muted-foreground font-mono text-[10px] tabular-nums">
                  最近 {recentGalleryImages.length} 张
                </span>
              )}
            </div>
            {recentGalleryImages.length > 0 ? (
              <div className="-mx-1 flex gap-1.5 overflow-x-auto p-1">
                {recentGalleryImages.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={`从历史画廊选用：${entry.prompt}`}
                    onClick={() => {
                      onSelectGalleryImage(entry, activeSlot);
                      onOpenChange(false);
                    }}
                    className="claw-press group border-border/80 bg-muted hover:border-primary hover:ring-primary/25 relative size-12 shrink-0 cursor-pointer overflow-hidden rounded-lg border transition-all hover:ring-2"
                  >
                    <img src={entry.url} alt={entry.prompt} className="size-full object-cover" />
                  </button>
                ))}
              </div>
            ) : (
              <p className="border-border/80 text-muted-foreground rounded-lg border border-dashed px-2.5 py-2 text-[11px]">
                暂无历史生图作品，生成后可在此一键复用
              </p>
            )}
          </div>

          {isVideoMode && (
            <div className="border-border/60 flex items-center justify-between border-t pt-2">
              <button
                type="button"
                onClick={() => {
                  onToggleVideoFrameTray();
                  onOpenChange(false);
                }}
                className="text-muted-foreground hover:text-foreground cursor-pointer text-[11px]"
              >
                {showVideoFrameTray ? '收起首尾帧托盘' : '展开首尾帧双槽托盘'}
              </button>
              {(firstFrameDataUrl || lastFrameDataUrl) && (
                <button
                  type="button"
                  onClick={() => {
                    onSwapVideoFrames();
                    onOpenChange(false);
                  }}
                  className="text-primary inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium hover:underline"
                >
                  <ArrowLeftRightIcon className="size-3" />
                  <span>互换首尾帧</span>
                </button>
              )}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
