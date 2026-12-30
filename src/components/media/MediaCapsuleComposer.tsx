import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircleIcon, BanIcon, CheckCircle2Icon, XIcon } from 'lucide-react';

import { detectPromptAspectRatio } from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import type { MediaKind } from '@/types/media';

import {
  getAspectRatioPreset,
  getVisibleCustomProviderModels,
  IMAGE_ASPECT_RATIOS,
  VIDEO_ASPECT_RATIOS,
} from './media-studio-helpers';
import { AnimatedInlineTray } from './composer/AnimatedInlineTray';
import { ClipboardSmartPopover } from './composer/ClipboardSmartPopover';
import { ComposerPromptArea } from './composer/ComposerPromptArea';
import { ComposerRightActions } from './composer/ComposerRightActions';
import { PILL_ACTIVE_CLASS, PILL_BASE_CLASS } from './composer/helpers';
import { MediaReferenceTrays } from './composer/MediaReferenceTrays';
import { MediaSourcePickerPopover } from './composer/MediaSourcePickerPopover';
import {
  AspectRatioPopover,
  CameraMotionPopover,
  ModelProviderPopover,
  QualityDurationPopover,
} from './composer/MediaToolbarPopovers';
import { PasteChoiceBar } from './composer/PasteChoiceBar';
import { PolishDiffCard } from './composer/PolishDiffCard';
import type {
  GalleryImageOption,
  MediaCapsuleComposerProps,
  MediaImageSlot,
  MediaPolishSuggestion,
  VideoFrameTarget,
} from './composer/types';
import { useMediaComposerClipboard } from './composer/useMediaComposerClipboard';

export type { GalleryImageOption, MediaCapsuleComposerProps, MediaPolishSuggestion };

/**
 * 居中 `max-w-[860px]` 胶囊式媒体创作器：
 * - 支持智能剪贴板 Popover 与非破坏性 `⌘V` 粘贴选择条（图片/图片链接/长文本全可选，拒绝静默覆盖）
 * - 多来源参考图与首尾帧选择器（剪贴板 / 本地文件 / 历史画廊缩略图）+ ⇄ 首尾帧互换
 * - 风格可选的非破坏性 AI 润色对比卡片（采用/追加/换一版/放弃/撤销）
 * - 顶角微工具栏（字数统计、展开/收起编辑区、可撤销清空）与智能画面比例建议芯片
 */
export function MediaCapsuleComposer({
  activeTab,
  submitting,
  polishing = false,
  textareaRef,
  enabledCustomProviders,
  providerCustomModels = {},
  providerHiddenModels = {},
  recentGalleryImages = [],
  visibleError,
  formError,
  notice,
  onDismissVisibleError,
  onDismissFormError,
  onFormError,
  onNotice,
  prompt,
  onChangePrompt,
  polishStyle,
  onChangePolishStyle,
  onPolish,
  polishSuggestion,
  onAcceptPolish,
  onAppendPolish,
  onRetryPolish,
  onDismissPolish,
  canUndoPolish,
  onUndoPolish,
  onSubmit,
  imageProvider,
  imageModel,
  imageAspectRatio,
  imageResolution,
  imageCount,
  negativePrompt,
  sourceImageDataUrl,
  strength,
  onChangeImageProvider,
  onChangeImageModel,
  onChangeImageAspectRatio,
  onChangeImageResolution,
  onChangeImageCount,
  onChangeNegativePrompt,
  onChangeSourceImage,
  onChangeStrength,
  onHandoffToVideoFrame,
  videoProvider,
  videoModel,
  videoAspectRatio,
  videoDurationSecs,
  videoResolution,
  cameraMotion,
  firstFrameDataUrl,
  firstFrameFromImageStudio,
  lastFrameDataUrl,
  onChangeVideoProvider,
  onChangeVideoModel,
  onChangeVideoAspectRatio,
  onChangeVideoDuration,
  onChangeVideoResolution,
  onToggleCameraMotion,
  onChangeFirstFrame,
  onChangeLastFrame,
  onSwapVideoFrames,
}: MediaCapsuleComposerProps) {
  const isImage = activeTab === 'image';
  const activeProvider = isImage ? imageProvider : videoProvider;
  const activeModel = isImage ? imageModel : videoModel;
  const activeAspectRatio = isImage ? imageAspectRatio : videoAspectRatio;
  const ratioPresets = isImage ? IMAGE_ASPECT_RATIOS : VIDEO_ASPECT_RATIOS;
  const currentRatioPreset = getAspectRatioPreset(activeAspectRatio, ratioPresets);

  const refInputRef = useRef<HTMLInputElement | null>(null);
  const firstFrameInputRef = useRef<HTMLInputElement | null>(null);
  const lastFrameInputRef = useRef<HTMLInputElement | null>(null);

  const [referenceTrayOpen, setReferenceTrayOpen] = useState(false);
  const [negativePromptOpen, setNegativePromptOpen] = useState(false);
  const [frameTrayOpen, setFrameTrayOpen] = useState(false);
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [undoClearPrompt, setUndoClearPrompt] = useState<string | null>(null);
  const [dismissedRatioKey, setDismissedRatioKey] = useState<string | null>(null);
  const [refSourcePopoverOpen, setRefSourcePopoverOpen] = useState(false);
  const [frameSourcePopoverOpen, setFrameSourcePopoverOpen] = useState(false);
  const [videoPickerTarget, setVideoPickerTarget] = useState<VideoFrameTarget>('first');
  const [polishMenuOpen, setPolishMenuOpen] = useState(false);

  const openReferenceTray = useCallback(() => setReferenceTrayOpen(true), []);
  const openFrameTray = useCallback(() => setFrameTrayOpen(true), []);
  const openNegativePrompt = useCallback(() => setNegativePromptOpen(true), []);
  const closeSourcePopovers = useCallback(() => {
    setRefSourcePopoverOpen(false);
    setFrameSourcePopoverOpen(false);
  }, []);
  const clearUndoPrompt = useCallback(() => setUndoClearPrompt(null), []);

  const clipboard = useMediaComposerClipboard({
    activeTab,
    isImage,
    prompt,
    sourceImageDataUrl,
    firstFrameDataUrl,
    lastFrameDataUrl,
    textareaRef,
    onChangePrompt,
    onChangeNegativePrompt,
    onChangeSourceImage,
    onChangeFirstFrame,
    onChangeLastFrame,
    onFormError,
    onNotice,
    onOpenReferenceTray: openReferenceTray,
    onOpenFrameTray: openFrameTray,
    onOpenNegativePrompt: openNegativePrompt,
    onCloseSourcePopovers: closeSourcePopovers,
    onClearUndoPrompt: clearUndoPrompt,
  });

  // 切换模态时清理临时交互条与弹窗，避免跨模态误操作
  useEffect(() => {
    setUndoClearPrompt(null);
    setRefSourcePopoverOpen(false);
    setFrameSourcePopoverOpen(false);
  }, [activeTab]);

  // 当外部（做同款 / 设为参考图 / 以此图生视频）注入数据时自动保持对应内联条展开体验一致
  useEffect(() => {
    if (negativePrompt) {
      setNegativePromptOpen(true);
    }
  }, [negativePrompt]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeight = editorExpanded ? 300 : 140;
    const minHeight = editorExpanded ? 110 : 44;
    el.style.height = 'auto';
    const nextHeight = Math.min(maxHeight, Math.max(minHeight, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [prompt, activeTab, editorExpanded, textareaRef]);

  const allowedRatios = useMemo(() => ratioPresets.map((ratio) => ratio.value), [ratioPresets]);

  const detectedRatio = useMemo(
    () => detectPromptAspectRatio(prompt, allowedRatios),
    [prompt, allowedRatios],
  );

  const ratioSuggestionKey = detectedRatio ? `${activeTab}:${detectedRatio}` : null;
  const showRatioSuggestion =
    Boolean(detectedRatio) &&
    detectedRatio !== activeAspectRatio &&
    dismissedRatioKey !== ratioSuggestionKey;

  useEffect(() => {
    if (!detectedRatio) {
      setDismissedRatioKey(null);
    }
  }, [detectedRatio]);

  const selectedCustomModels = useMemo(() => {
    const provider = enabledCustomProviders.find((p) => p.id === activeProvider);
    if (!provider) return [];
    const targetModality: MediaKind = isImage ? 'image' : 'video';
    const matched = getVisibleCustomProviderModels(
      provider,
      providerCustomModels,
      providerHiddenModels,
      targetModality,
    );
    if (matched.length > 0) return matched;
    return getVisibleCustomProviderModels(provider, providerCustomModels, providerHiddenModels);
  }, [activeProvider, enabledCustomProviders, isImage, providerCustomModels, providerHiddenModels]);

  const handlePickLocalFile = useCallback((slot: MediaImageSlot) => {
    if (slot === 'image') {
      refInputRef.current?.click();
    } else if (slot === 'first') {
      firstFrameInputRef.current?.click();
    } else {
      lastFrameInputRef.current?.click();
    }
  }, []);

  const handleRemoveSourceImage = useCallback(() => {
    onChangeSourceImage(null);
    setReferenceTrayOpen(false);
  }, [onChangeSourceImage]);

  const handlePromptChange = (val: string) => {
    if (undoClearPrompt !== null) {
      setUndoClearPrompt(null);
    }
    onChangePrompt(val);
  };

  const handleClearPrompt = () => {
    if (!prompt) return;
    setUndoClearPrompt(prompt);
    onChangePrompt('');
    textareaRef.current?.focus();
  };

  const handleUndoClearPrompt = () => {
    if (undoClearPrompt === null) return;
    onChangePrompt(undoClearPrompt);
    setUndoClearPrompt(null);
    textareaRef.current?.focus();
  };

  const handleSelectGalleryImage = useCallback(
    (entry: GalleryImageOption, slot: MediaImageSlot) => {
      clipboard.applyImageToSlot(
        entry.url,
        slot,
        slot === 'image'
          ? '已从历史画廊设为参考图'
          : slot === 'first'
            ? '已从历史画廊设为首帧'
            : '已从历史画廊设为尾帧',
      );
    },
    [clipboard],
  );

  const handleSourcePopoverOpenChange = (open: boolean) => {
    if (open) {
      clipboard.setSourceClipboardHint(null);
      if (!isImage) {
        setVideoPickerTarget(!firstFrameDataUrl ? 'first' : !lastFrameDataUrl ? 'last' : 'first');
      }
    }
    if (isImage) {
      setRefSourcePopoverOpen(open);
    } else {
      setFrameSourcePopoverOpen(open);
    }
  };

  const handleTriggerSubmit = () => {
    clipboard.setPasteChoice(null);
    setUndoClearPrompt(null);
    void onSubmit();
  };

  const showImageReferenceTray = isImage && (Boolean(sourceImageDataUrl) || referenceTrayOpen);
  const showVideoFrameTray =
    !isImage && (Boolean(firstFrameDataUrl || lastFrameDataUrl) || frameTrayOpen);
  const showNegativeInput = isImage && (negativePromptOpen || negativePrompt.length > 0);
  const activeError = formError ?? visibleError;
  const activePolishSuggestion =
    polishSuggestion && polishSuggestion.kind === activeTab ? polishSuggestion : null;

  return (
    <div className="bg-background shrink-0 px-3.5 pt-1.5 pb-3 sm:px-4 sm:pt-2 sm:pb-3.5">
      {/* Hidden File Inputs */}
      <input
        ref={refInputRef}
        type="file"
        accept="image/*"
        aria-label="上传参考图文件"
        className="sr-only"
        onChange={(e) => {
          void clipboard.handleLoadFile(e.target.files?.[0], 'image');
          e.target.value = '';
        }}
      />
      <input
        ref={firstFrameInputRef}
        type="file"
        accept="image/*"
        aria-label="上传首帧参考图文件"
        className="sr-only"
        onChange={(e) => {
          void clipboard.handleLoadFile(e.target.files?.[0], 'first');
          e.target.value = '';
        }}
      />
      <input
        ref={lastFrameInputRef}
        type="file"
        accept="image/*"
        aria-label="上传尾帧参考图文件"
        className="sr-only"
        onChange={(e) => {
          void clipboard.handleLoadFile(e.target.files?.[0], 'last');
          e.target.value = '';
        }}
      />

      {/* Centered Notice / Error Banners */}
      <AnimatedInlineTray open={Boolean(activeError)}>
        {activeError && (
          <div className="mx-auto mb-2 max-w-[860px]">
            <div
              key={activeError}
              role="alert"
              className="claw-panel-enter border-destructive/25 bg-destructive/8 text-destructive flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-xs"
            >
              <span className="flex min-w-0 items-center gap-2">
                <AlertCircleIcon className="size-3.5 shrink-0" />
                <span className="truncate">{activeError}</span>
              </span>
              <button
                type="button"
                aria-label={formError ? '关闭表单提示' : '关闭错误提示'}
                onClick={() => {
                  if (formError) onDismissFormError();
                  else onDismissVisibleError();
                }}
                className="claw-press hover:bg-destructive/15 cursor-pointer rounded p-0.5 transition-colors"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          </div>
        )}
      </AnimatedInlineTray>

      <AnimatedInlineTray open={Boolean(notice)}>
        {notice && (
          <div className="mx-auto mb-2 max-w-[860px]">
            <div
              key={notice}
              role="status"
              className="claw-panel-enter border-primary/25 bg-primary/8 text-primary flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
            >
              <CheckCircle2Icon className="size-3.5 shrink-0" />
              <span className="truncate">{notice}</span>
            </div>
          </div>
        )}
      </AnimatedInlineTray>

      {/* Non-Destructive AI Polish Preview & Comparison Card */}
      <PolishDiffCard
        suggestion={activePolishSuggestion}
        polishing={polishing}
        onAccept={onAcceptPolish}
        onAppend={onAppendPolish}
        onRetry={onRetryPolish}
        onDismiss={onDismissPolish}
      />

      {/* Smart Non-Destructive Paste Choice Bar */}
      <PasteChoiceBar
        pasteChoice={clipboard.pasteChoice}
        isImage={isImage}
        prompt={prompt}
        firstFrameDataUrl={firstFrameDataUrl}
        lastFrameDataUrl={lastFrameDataUrl}
        fetchingImageUrl={clipboard.fetchingImageUrl}
        onApplyImageToSlot={clipboard.applyImageToSlot}
        onClearSourceImage={() => onChangeSourceImage(null)}
        onClearSourceImageAndTray={handleRemoveSourceImage}
        onHandoffToVideoFrame={onHandoffToVideoFrame}
        onFetchImageUrlToSlot={clipboard.handleFetchImageUrlToSlot}
        onChangePrompt={onChangePrompt}
        onFillNegativePrompt={(val) => {
          onChangeNegativePrompt(val);
          setNegativePromptOpen(true);
        }}
        onNotice={onNotice}
        onDismiss={() => clipboard.setPasteChoice(null)}
      />

      {/* Centered Capsule Card */}
      <div
        onPaste={clipboard.handleSmartPaste}
        onDragOver={(e) => {
          e.preventDefault();
          clipboard.setComposerDragOver(true);
        }}
        onDragLeave={(e) => {
          const related = e.relatedTarget as Node | null;
          if (related && e.currentTarget.contains(related)) return;
          clipboard.setComposerDragOver(false);
        }}
        onDrop={clipboard.handleComposerDrop}
        className={cn(
          'border-border bg-card focus-within:border-primary/50 focus-within:ring-primary/12 @container mx-auto w-full max-w-[860px] rounded-2xl border p-2.5 shadow-xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-within:ring-2 @[600px]:p-3',
          clipboard.composerDragOver && 'border-primary ring-primary/20 ring-2',
        )}
      >
        <MediaReferenceTrays
          showImageReferenceTray={showImageReferenceTray}
          showVideoFrameTray={showVideoFrameTray}
          showNegativeInput={showNegativeInput}
          sourceImageDataUrl={sourceImageDataUrl}
          strength={strength}
          firstFrameDataUrl={firstFrameDataUrl}
          firstFrameFromImageStudio={firstFrameFromImageStudio}
          lastFrameDataUrl={lastFrameDataUrl}
          negativePrompt={negativePrompt}
          onPickLocalFile={handlePickLocalFile}
          onDropFileOnSlot={(file, slot) => {
            void clipboard.handleLoadFile(file, slot);
          }}
          onOpenRefSourcePopover={() => setRefSourcePopoverOpen(true)}
          onChangeStrength={onChangeStrength}
          onRemoveSourceImage={handleRemoveSourceImage}
          onCloseReferenceTray={() => setReferenceTrayOpen(false)}
          onChangeFirstFrame={onChangeFirstFrame}
          onChangeLastFrame={onChangeLastFrame}
          onSwapVideoFrames={onSwapVideoFrames}
          onCloseFrameTray={() => setFrameTrayOpen(false)}
          onChangeNegativePrompt={onChangeNegativePrompt}
          onClearAndCloseNegativePrompt={() => {
            onChangeNegativePrompt('');
            setNegativePromptOpen(false);
          }}
        />

        <ComposerPromptArea
          isImage={isImage}
          textareaRef={textareaRef}
          prompt={prompt}
          editorExpanded={editorExpanded}
          undoClearPrompt={undoClearPrompt}
          canUndoPolish={canUndoPolish}
          hasActivePolishSuggestion={Boolean(activePolishSuggestion)}
          detectedRatio={detectedRatio}
          showRatioSuggestion={showRatioSuggestion}
          onChangePrompt={handlePromptChange}
          onToggleEditorExpanded={() => setEditorExpanded((prev) => !prev)}
          onClearPrompt={handleClearPrompt}
          onUndoClearPrompt={handleUndoClearPrompt}
          onUndoPolish={onUndoPolish}
          onApplyDetectedRatio={(ratio) => {
            if (isImage) onChangeImageAspectRatio(ratio);
            else onChangeVideoAspectRatio(ratio);
            onNotice?.(`已切换画面比例为 ${ratio}`);
          }}
          onDismissRatioSuggestion={() => setDismissedRatioKey(ratioSuggestionKey)}
          onTriggerSubmit={handleTriggerSubmit}
        />

        {/* Tactile Bottom Parameter Pill Bar */}
        <div
          key={activeTab}
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-1.5 pt-1.5 @[600px]:pt-2 @[700px]:flex-nowrap"
        >
          {/* Left Parameter Pills */}
          <div className="flex min-w-0 flex-1 [scrollbar-width:none] flex-wrap items-center gap-1 @[700px]:flex-nowrap @[700px]:gap-1.5 @[700px]:overflow-x-auto [&::-webkit-scrollbar]:hidden">
            <ModelProviderPopover
              isImage={isImage}
              activeModel={activeModel}
              imageProvider={imageProvider}
              videoProvider={videoProvider}
              enabledCustomProviders={enabledCustomProviders}
              selectedCustomModels={selectedCustomModels}
              onChangeImageProvider={onChangeImageProvider}
              onChangeVideoProvider={onChangeVideoProvider}
              onChangeImageModel={onChangeImageModel}
              onChangeVideoModel={onChangeVideoModel}
            />

            <AspectRatioPopover
              activeAspectRatio={activeAspectRatio}
              currentRatioPreset={currentRatioPreset}
              ratioPresets={ratioPresets}
              onChangeAspectRatio={(ratio) =>
                isImage ? onChangeImageAspectRatio(ratio) : onChangeVideoAspectRatio(ratio)
              }
            />

            <QualityDurationPopover
              isImage={isImage}
              imageResolution={imageResolution}
              imageCount={imageCount}
              videoDurationSecs={videoDurationSecs}
              videoResolution={videoResolution}
              onChangeImageResolution={onChangeImageResolution}
              onChangeImageCount={onChangeImageCount}
              onChangeVideoDuration={onChangeVideoDuration}
              onChangeVideoResolution={onChangeVideoResolution}
            />

            <MediaSourcePickerPopover
              mode={isImage ? 'image' : 'video'}
              open={isImage ? refSourcePopoverOpen : frameSourcePopoverOpen}
              onOpenChange={handleSourcePopoverOpenChange}
              sourceImageDataUrl={sourceImageDataUrl}
              firstFrameDataUrl={firstFrameDataUrl}
              lastFrameDataUrl={lastFrameDataUrl}
              videoPickerTarget={videoPickerTarget}
              onChangeVideoPickerTarget={setVideoPickerTarget}
              showVideoFrameTray={showVideoFrameTray}
              onToggleVideoFrameTray={() => setFrameTrayOpen((prev) => !prev)}
              onSwapVideoFrames={onSwapVideoFrames}
              onRemoveSourceImage={handleRemoveSourceImage}
              sourceClipboardBusy={clipboard.sourceClipboardBusy}
              fetchingImageUrl={clipboard.fetchingImageUrl}
              sourceClipboardHint={clipboard.sourceClipboardHint}
              recentGalleryImages={recentGalleryImages}
              onReadClipboardForSlot={clipboard.handleReadClipboardForSlot}
              onPickLocalFile={handlePickLocalFile}
              onSelectGalleryImage={handleSelectGalleryImage}
            />

            {isImage ? (
              <button
                type="button"
                aria-pressed={showNegativeInput}
                onClick={() => setNegativePromptOpen((prev) => !prev)}
                className={cn(
                  PILL_BASE_CLASS,
                  negativePrompt.trim().length > 0 && PILL_ACTIVE_CLASS,
                )}
              >
                <BanIcon className="size-3" />
                <span>反向词</span>
              </button>
            ) : (
              <CameraMotionPopover
                cameraMotion={cameraMotion}
                onToggleCameraMotion={onToggleCameraMotion}
              />
            )}

            <ClipboardSmartPopover
              open={clipboard.clipboardPopoverOpen}
              onOpenChange={clipboard.setClipboardPopoverOpen}
              loading={clipboard.clipboardLoading}
              snapshot={clipboard.clipboardSnapshot}
              fetchingImageUrl={clipboard.fetchingImageUrl}
              isImage={isImage}
              prompt={prompt}
              sourceImageDataUrl={sourceImageDataUrl}
              firstFrameDataUrl={firstFrameDataUrl}
              lastFrameDataUrl={lastFrameDataUrl}
              onRefresh={clipboard.refreshClipboardSnapshot}
              onApplyImageToSlot={clipboard.applyImageToSlot}
              onHandoffToVideoFrame={onHandoffToVideoFrame}
              onFetchImageUrlToSlot={(url, slot) => clipboard.handleFetchImageUrlToSlot(url, slot)}
              onAppendText={clipboard.handleAppendClipboardText}
              onReplaceText={clipboard.handleReplaceClipboardText}
              onFillNegative={clipboard.handleFillClipboardNegative}
            />
          </div>

          <ComposerRightActions
            isImage={isImage}
            submitting={submitting}
            polishing={polishing}
            polishStyle={polishStyle}
            polishMenuOpen={polishMenuOpen}
            onPolishMenuOpenChange={setPolishMenuOpen}
            onChangePolishStyle={onChangePolishStyle}
            onPolish={onPolish}
            onTriggerSubmit={handleTriggerSubmit}
          />
        </div>
      </div>
    </div>
  );
}
