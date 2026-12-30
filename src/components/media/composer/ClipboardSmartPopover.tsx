import { ClipboardIcon, Link2Icon, RefreshCwIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import type { ClipboardSnapshot } from '@/lib/clipboard';
import { cn } from '@/lib/utils';

import { formatByteSize, PILL_BASE_CLASS } from './helpers';
import type { MediaImageSlot } from './types';

export interface ClipboardSmartPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  loading: boolean;
  snapshot: ClipboardSnapshot | null;
  fetchingImageUrl: boolean;
  isImage: boolean;
  prompt: string;
  sourceImageDataUrl: string | null;
  firstFrameDataUrl: string | null;
  lastFrameDataUrl: string | null;
  onRefresh: () => Promise<void>;
  onApplyImageToSlot: (dataUrl: string, slot: MediaImageSlot, noticeText?: string) => void;
  onHandoffToVideoFrame: (dataUrl: string) => void;
  onFetchImageUrlToSlot: (url: string, slot: MediaImageSlot) => Promise<void>;
  onAppendText: (text: string) => void;
  onReplaceText: (text: string) => void;
  onFillNegative: (text: string) => void;
}

/**
 * 专用智能剪贴板 Popover 胶囊：
 * 识别系统剪贴板中的图片、图片链接、纯文本与空态，按生图/生视频模式提供非破坏性选项。
 */
export function ClipboardSmartPopover({
  open,
  onOpenChange,
  loading,
  snapshot,
  fetchingImageUrl,
  isImage,
  prompt,
  sourceImageDataUrl,
  firstFrameDataUrl,
  lastFrameDataUrl,
  onRefresh,
  onApplyImageToSlot,
  onHandoffToVideoFrame,
  onFetchImageUrlToSlot,
  onAppendText,
  onReplaceText,
  onFillNegative,
}: ClipboardSmartPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="从剪贴板读取"
          title="从剪贴板读取图片或内容"
          data-testid="media-clipboard-trigger"
          className={PILL_BASE_CLASS}
        >
          <ClipboardIcon className="size-3.5 shrink-0" />
          <span className="hidden @[800px]:inline">剪贴板</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-80 space-y-2.5 rounded-xl p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-foreground/90 text-xs font-semibold">智能剪贴板</span>
          <button
            type="button"
            aria-label="重新读取剪贴板"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="claw-press text-muted-foreground hover:bg-muted hover:text-foreground inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] transition-colors disabled:opacity-60"
          >
            <RefreshCwIcon className={cn('size-3', loading && 'animate-spin')} />
            <span>重新读取</span>
          </button>
        </div>

        {loading ? (
          <div className="border-border/70 bg-muted/30 text-muted-foreground flex items-center gap-2 rounded-xl border px-3 py-4 text-xs">
            <Spinner className="text-primary size-3.5" />
            <span>正在读取剪贴板内容…</span>
          </div>
        ) : snapshot?.image ? (
          <div className="space-y-2.5">
            <div className="border-border/75 bg-muted/30 flex items-center gap-2.5 rounded-xl border p-2">
              <img
                src={snapshot.image.dataUrl}
                alt="剪贴板图片预览"
                className="border-border/80 bg-background size-12 shrink-0 rounded-lg border object-cover"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-foreground truncate text-xs font-medium">
                  {snapshot.image.sourceName || '剪贴板图片'}
                </p>
                <p className="text-muted-foreground font-mono text-[10.5px] tabular-nums">
                  {[
                    snapshot.image.width && snapshot.image.height
                      ? `${snapshot.image.width}×${snapshot.image.height}`
                      : null,
                    formatByteSize(snapshot.image.sizeBytes),
                  ]
                    .filter(Boolean)
                    .join(' · ') || '已就绪'}
                </p>
              </div>
            </div>

            {isImage ? (
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 flex-1 rounded-lg px-2.5 text-xs"
                  onClick={() => {
                    const img = snapshot.image;
                    if (!img) return;
                    onApplyImageToSlot(
                      img.dataUrl,
                      'image',
                      sourceImageDataUrl ? '已替换为剪贴板参考图' : '已将剪贴板图片设为参考图',
                    );
                    onOpenChange(false);
                  }}
                >
                  {sourceImageDataUrl ? '替换当前参考图' : '设为参考图（图生图）'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => {
                    const img = snapshot.image;
                    if (!img) return;
                    onHandoffToVideoFrame(img.dataUrl);
                    onOpenChange(false);
                  }}
                >
                  转去视频首帧
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-lg px-2 text-xs"
                  onClick={() => {
                    const img = snapshot.image;
                    if (!img) return;
                    onApplyImageToSlot(
                      img.dataUrl,
                      'first',
                      firstFrameDataUrl ? '已替换为剪贴板首帧' : '已将剪贴板图片设为首帧',
                    );
                    onOpenChange(false);
                  }}
                >
                  设为首帧{firstFrameDataUrl ? ' · 已有' : ''}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-lg px-2 text-xs"
                  onClick={() => {
                    const img = snapshot.image;
                    if (!img) return;
                    onApplyImageToSlot(
                      img.dataUrl,
                      'last',
                      lastFrameDataUrl ? '已替换为剪贴板尾帧' : '已将剪贴板图片设为尾帧',
                    );
                    onOpenChange(false);
                  }}
                >
                  设为尾帧{lastFrameDataUrl ? ' · 已有' : ''}
                </Button>
              </div>
            )}
          </div>
        ) : snapshot?.isImageUrl && snapshot.urls[0] ? (
          <div className="space-y-2.5">
            <div className="border-border/75 bg-muted/30 rounded-xl border px-2.5 py-2">
              <span className="text-primary inline-flex items-center gap-1 text-[10.5px] font-medium">
                <Link2Icon className="size-3" />
                图片链接
              </span>
              <p className="text-foreground/85 mt-1 truncate font-mono text-[11px]">
                {snapshot.urls[0]}
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {isImage ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={fetchingImageUrl}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 flex-1 gap-1 rounded-lg px-2.5 text-xs"
                  onClick={() => void onFetchImageUrlToSlot(snapshot.urls[0]!, 'image')}
                >
                  {fetchingImageUrl && <Spinner className="size-3" />}
                  <span>拉取为参考图</span>
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={fetchingImageUrl}
                    className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 flex-1 gap-1 rounded-lg px-2 text-xs"
                    onClick={() => void onFetchImageUrlToSlot(snapshot.urls[0]!, 'first')}
                  >
                    {fetchingImageUrl && <Spinner className="size-3" />}
                    <span>拉取为首帧</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={fetchingImageUrl}
                    className="h-7 flex-1 rounded-lg px-2 text-xs"
                    onClick={() => void onFetchImageUrlToSlot(snapshot.urls[0]!, 'last')}
                  >
                    拉取为尾帧
                  </Button>
                </>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:text-foreground h-7 rounded-lg px-2 text-xs"
                onClick={() => onAppendText(snapshot.urls[0]!)}
              >
                仅填入提示词
              </Button>
            </div>
          </div>
        ) : snapshot?.text && snapshot.text.trim().length > 0 ? (
          <div className="space-y-2.5">
            <div className="border-border/75 bg-muted/30 rounded-xl border px-2.5 py-2">
              <p className="text-foreground/90 line-clamp-2 text-xs leading-relaxed">
                {snapshot.text}
              </p>
              <p className="text-muted-foreground mt-1 font-mono text-[10px] tabular-nums">
                {snapshot.charCount} 字 · {snapshot.lineCount} 行
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {prompt.trim().length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => onAppendText(snapshot.text ?? '')}
                >
                  追加到提示词
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant={prompt.trim().length > 0 ? 'outline' : 'default'}
                className="h-7 rounded-lg px-2.5 text-xs"
                onClick={() => onReplaceText(snapshot.text ?? '')}
              >
                替换提示词
              </Button>
              {isImage && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => onFillNegative(snapshot.text ?? '')}
                >
                  填入反向词
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="border-border/80 bg-muted/20 space-y-2 rounded-xl border border-dashed p-3 text-center">
            <p className="text-muted-foreground text-xs leading-relaxed">
              剪贴板暂无图片或文本，复制截图、图片或提示词后再试
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 rounded-lg px-2.5 text-xs"
              onClick={() => void onRefresh()}
            >
              <RefreshCwIcon className="size-3" />
              <span>重新读取</span>
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
