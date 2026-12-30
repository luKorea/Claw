import { Link2Icon, RotateCcwIcon, XIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

import { AnimatedInlineTray } from './AnimatedInlineTray';
import type { MediaImageSlot, PasteChoiceState } from './types';

export interface PasteChoiceBarProps {
  pasteChoice: PasteChoiceState | null;
  isImage: boolean;
  prompt: string;
  firstFrameDataUrl: string | null;
  lastFrameDataUrl: string | null;
  fetchingImageUrl: boolean;
  onApplyImageToSlot: (dataUrl: string, slot: MediaImageSlot, noticeText?: string) => void;
  onClearSourceImage: () => void;
  onClearSourceImageAndTray: () => void;
  onHandoffToVideoFrame: (dataUrl: string) => void;
  onFetchImageUrlToSlot: (
    url: string,
    slot: MediaImageSlot,
    restorePrompt?: string,
  ) => Promise<void>;
  onChangePrompt: (val: string) => void;
  onFillNegativePrompt: (val: string) => void;
  onNotice?: (message: string) => void;
  onDismiss: () => void;
}

/**
 * 智能非破坏性粘贴选择条：
 * 覆盖图片载入撤销、参考图冲突替换、视频首/尾帧分配、图片链接拉取与长文本防误混 5 种交互状态。
 */
export function PasteChoiceBar({
  pasteChoice,
  isImage,
  prompt,
  firstFrameDataUrl,
  lastFrameDataUrl,
  fetchingImageUrl,
  onApplyImageToSlot,
  onClearSourceImage,
  onClearSourceImageAndTray,
  onHandoffToVideoFrame,
  onFetchImageUrlToSlot,
  onChangePrompt,
  onFillNegativePrompt,
  onNotice,
  onDismiss,
}: PasteChoiceBarProps) {
  return (
    <AnimatedInlineTray open={Boolean(pasteChoice)}>
      {pasteChoice && (
        <div className="mx-auto mb-2 max-w-[860px]">
          <div
            data-testid="media-paste-choice-bar"
            className="claw-panel-enter border-primary/30 bg-card/98 flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-3 py-2 shadow-xs"
          >
            {pasteChoice.kind === 'image-loaded-undo' && (
              <>
                <div className="flex min-w-0 items-center gap-2.5">
                  <img
                    src={pasteChoice.image.dataUrl}
                    alt="剪贴板参考图"
                    className="border-border/80 size-9 shrink-0 rounded-lg border object-cover"
                  />
                  <div className="min-w-0">
                    <p className="text-foreground text-xs font-medium">已从剪贴板载入参考图</p>
                    <p className="text-muted-foreground truncate text-[11px]">
                      {pasteChoice.image.sourceName}
                      {pasteChoice.image.width && pasteChoice.image.height
                        ? ` · ${pasteChoice.image.width}×${pasteChoice.image.height}`
                        : ''}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onClearSourceImage();
                      onHandoffToVideoFrame(pasteChoice.image.dataUrl);
                      onDismiss();
                    }}
                  >
                    转去视频首帧
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground h-7 gap-1 rounded-lg px-2 text-xs"
                    onClick={() => {
                      onClearSourceImageAndTray();
                      onDismiss();
                    }}
                  >
                    <RotateCcwIcon className="size-3" />
                    <span>撤销</span>
                  </Button>
                  <button
                    type="button"
                    aria-label="关闭剪贴板提示"
                    onClick={onDismiss}
                    className="claw-press text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer rounded-full p-1"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </>
            )}

            {pasteChoice.kind === 'image-conflict' && (
              <>
                <div className="flex min-w-0 items-center gap-2.5">
                  <img
                    src={pasteChoice.image.dataUrl}
                    alt="剪贴板新图片"
                    className="border-primary/35 size-10 shrink-0 rounded-lg border object-cover"
                  />
                  <div className="min-w-0">
                    <p className="text-foreground text-xs font-medium">剪贴板检测到新图片</p>
                    <p className="text-muted-foreground truncate text-[11px]">
                      当前已有参考图，请选择处理方式
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onApplyImageToSlot(pasteChoice.image.dataUrl, 'image', '已替换为新的参考图');
                      onDismiss();
                    }}
                  >
                    替换当前参考图
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onHandoffToVideoFrame(pasteChoice.image.dataUrl);
                      onDismiss();
                    }}
                  >
                    转去视频首帧
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground h-7 rounded-lg px-2 text-xs"
                    onClick={onDismiss}
                  >
                    忽略
                  </Button>
                </div>
              </>
            )}

            {pasteChoice.kind === 'video-image-choice' && (
              <>
                <div className="flex min-w-0 items-center gap-2.5">
                  <img
                    src={pasteChoice.image.dataUrl}
                    alt="剪贴板视频帧候选"
                    className="border-primary/35 size-10 shrink-0 rounded-lg border object-cover"
                  />
                  <div className="min-w-0">
                    <p className="text-foreground text-xs font-medium">
                      剪贴板检测到图片，选择填入位置
                    </p>
                    <p className="text-muted-foreground truncate text-[11px]">
                      {pasteChoice.image.sourceName}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onApplyImageToSlot(
                        pasteChoice.image.dataUrl,
                        'first',
                        firstFrameDataUrl ? '已替换视频首帧参考图' : '已设为视频首帧参考图',
                      );
                      onDismiss();
                    }}
                  >
                    设为首帧{firstFrameDataUrl ? '（替换）' : ''}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onApplyImageToSlot(
                        pasteChoice.image.dataUrl,
                        'last',
                        lastFrameDataUrl ? '已替换视频尾帧参考图' : '已设为视频尾帧参考图',
                      );
                      onDismiss();
                    }}
                  >
                    设为尾帧{lastFrameDataUrl ? '（替换）' : ''}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground h-7 rounded-lg px-2 text-xs"
                    onClick={onDismiss}
                  >
                    忽略
                  </Button>
                </div>
              </>
            )}

            {pasteChoice.kind === 'image-url' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-lg">
                    <Link2Icon className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-foreground text-xs font-medium">检测到图片链接</p>
                    <p className="text-muted-foreground max-w-[260px] truncate font-mono text-[11px]">
                      {pasteChoice.url}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isImage ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={fetchingImageUrl}
                      className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 gap-1 rounded-lg px-2.5 text-xs"
                      onClick={() =>
                        void onFetchImageUrlToSlot(
                          pasteChoice.url,
                          'image',
                          pasteChoice.previousPrompt,
                        )
                      }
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
                        className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 gap-1 rounded-lg px-2.5 text-xs"
                        onClick={() =>
                          void onFetchImageUrlToSlot(
                            pasteChoice.url,
                            'first',
                            pasteChoice.previousPrompt,
                          )
                        }
                      >
                        {fetchingImageUrl && <Spinner className="size-3" />}
                        <span>拉取为首帧</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={fetchingImageUrl}
                        className="h-7 rounded-lg px-2.5 text-xs"
                        onClick={() =>
                          void onFetchImageUrlToSlot(
                            pasteChoice.url,
                            'last',
                            pasteChoice.previousPrompt,
                          )
                        }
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
                    onClick={() => {
                      if (!prompt.includes(pasteChoice.url)) {
                        onChangePrompt(
                          prompt.trim() ? `${prompt.trim()} ${pasteChoice.url}` : pasteChoice.url,
                        );
                      }
                      onDismiss();
                    }}
                  >
                    保留为文本
                  </Button>
                </div>
              </>
            )}

            {pasteChoice.kind === 'long-text' && (
              <>
                <div className="min-w-0">
                  <p className="text-foreground text-xs font-medium">
                    已追加长文本（{pasteChoice.pastedText.length} 字），选择处理方式
                  </p>
                  <p className="text-muted-foreground max-w-[320px] truncate text-[11px]">
                    {pasteChoice.pastedText}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => {
                      onChangePrompt(pasteChoice.pastedText);
                      onDismiss();
                      onNotice?.('已替换为刚粘贴的提示词');
                    }}
                  >
                    替换原有提示词
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={onDismiss}
                  >
                    保留追加
                  </Button>
                  {isImage && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 rounded-lg px-2.5 text-xs"
                      onClick={() => {
                        onChangePrompt(pasteChoice.previousPrompt);
                        onFillNegativePrompt(pasteChoice.pastedText);
                        onDismiss();
                        onNotice?.('已将粘贴内容移入反向词');
                      }}
                    >
                      移入反向词
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground h-7 rounded-lg px-2 text-xs"
                    onClick={() => {
                      onChangePrompt(pasteChoice.previousPrompt);
                      onDismiss();
                    }}
                  >
                    撤销
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </AnimatedInlineTray>
  );
}
