import {
  ArrowLeftRightIcon,
  BanIcon,
  ImagePlusIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  XIcon,
} from 'lucide-react';

import { Label } from '@/components/ui/label';

import { AnimatedInlineTray } from './AnimatedInlineTray';
import type { MediaImageSlot } from './types';

export interface MediaReferenceTraysProps {
  showImageReferenceTray: boolean;
  showVideoFrameTray: boolean;
  showNegativeInput: boolean;
  sourceImageDataUrl: string | null;
  strength: number;
  firstFrameDataUrl: string | null;
  firstFrameFromImageStudio: boolean;
  lastFrameDataUrl: string | null;
  negativePrompt: string;
  onPickLocalFile: (slot: MediaImageSlot) => void;
  onDropFileOnSlot: (file: File | undefined, slot: MediaImageSlot) => void;
  onOpenRefSourcePopover: () => void;
  onChangeStrength: (val: number) => void;
  onRemoveSourceImage: () => void;
  onCloseReferenceTray: () => void;
  onChangeFirstFrame: (dataUrl: string | null) => void;
  onChangeLastFrame: (dataUrl: string | null) => void;
  onSwapVideoFrames: () => void;
  onCloseFrameTray: () => void;
  onChangeNegativePrompt: (val: string) => void;
  onClearAndCloseNegativePrompt: () => void;
}

/**
 * 胶囊创作器内部的可折叠媒体托盘集合：
 * - 生图模式参考图预览与重绘强度滑块
 * - 生视频模式首尾帧双槽托盘与 ⇄ 互换按钮
 * - 生图模式反向提示词内联输入框
 */
export function MediaReferenceTrays({
  showImageReferenceTray,
  showVideoFrameTray,
  showNegativeInput,
  sourceImageDataUrl,
  strength,
  firstFrameDataUrl,
  firstFrameFromImageStudio,
  lastFrameDataUrl,
  negativePrompt,
  onPickLocalFile,
  onDropFileOnSlot,
  onOpenRefSourcePopover,
  onChangeStrength,
  onRemoveSourceImage,
  onCloseReferenceTray,
  onChangeFirstFrame,
  onChangeLastFrame,
  onSwapVideoFrames,
  onCloseFrameTray,
  onChangeNegativePrompt,
  onClearAndCloseNegativePrompt,
}: MediaReferenceTraysProps) {
  return (
    <>
      {/* Image Mode Inline Reference Tray */}
      <AnimatedInlineTray open={showImageReferenceTray}>
        <div
          key={sourceImageDataUrl ? 'ref-loaded' : 'ref-empty'}
          className="claw-panel-enter border-border/75 bg-muted/35 mb-2.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-2.5 py-2"
        >
          {sourceImageDataUrl ? (
            <>
              <div className="flex items-center gap-2.5">
                <div className="border-primary/40 bg-background size-11 shrink-0 overflow-hidden rounded-lg border">
                  <img
                    src={sourceImageDataUrl}
                    alt="参考图预览"
                    className="size-full object-cover"
                  />
                </div>
                <div className="space-y-0.5">
                  <p className="text-foreground text-xs font-medium">图生图参考</p>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => onPickLocalFile('image')}
                      className="text-primary cursor-pointer hover:underline"
                    >
                      更换图片
                    </button>
                    <span className="text-border">·</span>
                    <button
                      type="button"
                      onClick={onOpenRefSourcePopover}
                      className="text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      从剪贴板/画廊换图
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex min-w-[180px] flex-1 items-center justify-end gap-2.5">
                <Label
                  htmlFor="capsule-i2i-strength"
                  className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
                >
                  <SlidersHorizontalIcon className="size-3" />
                  重绘强度
                </Label>
                <input
                  id="capsule-i2i-strength"
                  aria-label="重绘强度"
                  type="range"
                  min={0.1}
                  max={0.95}
                  step={0.05}
                  value={strength}
                  onChange={(e) => onChangeStrength(Number(e.target.value))}
                  className="accent-primary h-1.5 w-28 cursor-pointer sm:w-36"
                />
                <span className="text-primary w-8 font-mono text-xs font-medium tabular-nums">
                  {strength.toFixed(2)}
                </span>
                <button
                  type="button"
                  aria-label="移除参考图"
                  onClick={onRemoveSourceImage}
                  className="claw-press text-muted-foreground hover:bg-destructive/12 hover:text-destructive flex size-6 cursor-pointer items-center justify-center rounded-full transition-colors"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                aria-label="上传参考图"
                onClick={() => onPickLocalFile('image')}
                className="claw-press text-muted-foreground hover:text-foreground flex flex-1 cursor-pointer items-center gap-2 text-left text-xs transition-colors"
              >
                <span className="border-border bg-background text-primary flex size-9 items-center justify-center rounded-lg border border-dashed">
                  <ImagePlusIcon className="size-4" />
                </span>
                <span>点击选择参考图，或直接 ⌘V 粘贴 / 拖入图片开启图生图</span>
              </button>
              <button
                type="button"
                aria-label="关闭参考图栏"
                onClick={onCloseReferenceTray}
                className="claw-press text-muted-foreground hover:bg-muted flex size-6 cursor-pointer items-center justify-center rounded-full transition-colors"
              >
                <XIcon className="size-3.5" />
              </button>
            </>
          )}
        </div>
      </AnimatedInlineTray>

      {/* Video Mode Inline 2-Slot First / Last Frame Strip */}
      <AnimatedInlineTray open={showVideoFrameTray}>
        <div className="claw-panel-enter border-border/75 bg-muted/35 mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border p-2">
          {/* Slot 1: First Frame */}
          {firstFrameDataUrl ? (
            <div
              key="first-frame-filled"
              className="claw-panel-enter border-primary/40 bg-background flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-2 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <div className="bg-muted size-11 shrink-0 overflow-hidden rounded-md">
                  <img
                    src={firstFrameDataUrl}
                    alt="首帧参考图"
                    className="size-full object-cover"
                  />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-foreground text-xs font-medium">首帧参考图</span>
                    {firstFrameFromImageStudio && (
                      <span className="bg-primary/12 py-0.2 text-primary rounded-full px-1.5 text-[10px] font-medium">
                        来自生图
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onPickLocalFile('first')}
                    className="text-muted-foreground hover:text-primary cursor-pointer text-[11px]"
                  >
                    更换首帧
                  </button>
                </div>
              </div>
              <button
                type="button"
                aria-label="移除首帧参考图"
                onClick={() => onChangeFirstFrame(null)}
                className="claw-press text-muted-foreground hover:bg-destructive/12 hover:text-destructive flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ) : (
            <button
              key="first-frame-empty"
              type="button"
              onClick={() => onPickLocalFile('first')}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDropFileOnSlot(e.dataTransfer.files?.[0], 'first');
              }}
              className="claw-press border-border bg-background/70 text-muted-foreground hover:border-primary/50 hover:text-foreground flex h-14 min-w-[150px] flex-1 cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 text-xs transition-colors"
            >
              <PlusIcon className="text-primary size-4" />
              <span>首帧参考图</span>
            </button>
          )}

          {/* Tactile Swap First/Last Frame Button */}
          {(firstFrameDataUrl || lastFrameDataUrl) && (
            <button
              type="button"
              aria-label="互换首尾帧"
              onClick={onSwapVideoFrames}
              className="claw-press border-border/80 bg-background text-muted-foreground hover:border-primary/50 hover:bg-primary/8 hover:text-primary flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border shadow-2xs transition-colors"
            >
              <ArrowLeftRightIcon className="size-3.5" />
            </button>
          )}

          {/* Slot 2: Last Frame */}
          {lastFrameDataUrl ? (
            <div
              key="last-frame-filled"
              className="claw-panel-enter border-primary/40 bg-background flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border px-2 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <div className="bg-muted size-11 shrink-0 overflow-hidden rounded-md">
                  <img src={lastFrameDataUrl} alt="尾帧参考图" className="size-full object-cover" />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <span className="text-foreground block text-xs font-medium">尾帧（可选）</span>
                  <button
                    type="button"
                    onClick={() => onPickLocalFile('last')}
                    className="text-muted-foreground hover:text-primary cursor-pointer text-[11px]"
                  >
                    更换尾帧
                  </button>
                </div>
              </div>
              <button
                type="button"
                aria-label="移除尾帧参考图"
                onClick={() => onChangeLastFrame(null)}
                className="claw-press text-muted-foreground hover:bg-destructive/12 hover:text-destructive flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          ) : (
            <button
              key="last-frame-empty"
              type="button"
              onClick={() => onPickLocalFile('last')}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDropFileOnSlot(e.dataTransfer.files?.[0], 'last');
              }}
              className="claw-press border-border bg-background/70 text-muted-foreground hover:border-primary/50 hover:text-foreground flex h-14 min-w-[150px] flex-1 cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 text-xs transition-colors"
            >
              <PlusIcon className="text-muted-foreground size-4" />
              <span>尾帧（可选）</span>
            </button>
          )}

          {!firstFrameDataUrl && !lastFrameDataUrl && (
            <button
              type="button"
              aria-label="关闭首尾帧栏"
              onClick={onCloseFrameTray}
              className="claw-press text-muted-foreground hover:bg-muted flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
            >
              <XIcon className="size-3.5" />
            </button>
          )}
        </div>
      </AnimatedInlineTray>

      {/* Collapsible Inline Negative Prompt Input (Image Mode) */}
      <AnimatedInlineTray open={showNegativeInput}>
        <div className="claw-panel-enter border-border/75 bg-muted/30 mb-2 flex items-center gap-2 rounded-xl border px-2.5 py-1.5">
          <span className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-[11px] font-medium">
            <BanIcon className="size-3" />
            反向词
          </span>
          <input
            type="text"
            aria-label="反向提示词"
            value={negativePrompt}
            onChange={(e) => onChangeNegativePrompt(e.target.value)}
            placeholder="排除元素：模糊、畸变、水印、低画质…"
            className="text-foreground placeholder:text-muted-foreground/70 min-w-0 flex-1 bg-transparent text-xs focus:outline-none"
          />
          <button
            type="button"
            aria-label="清空并收起反向提示词"
            onClick={onClearAndCloseNegativePrompt}
            className="claw-press text-muted-foreground hover:bg-muted hover:text-foreground flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
          >
            <XIcon className="size-3" />
          </button>
        </div>
      </AnimatedInlineTray>
    </>
  );
}
