import {
  type DragEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircleIcon,
  BanIcon,
  CameraIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  FilmIcon,
  FrameIcon,
  ImageIcon,
  ImagePlusIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';

import {
  PRESET_IMAGE_MODELS,
  PRESET_VIDEO_MODELS,
  VIDEO_CAMERA_MOTIONS,
  VIDEO_DURATIONS,
  VIDEO_RESOLUTIONS,
  type MediaKind,
} from '@/types/media';
import type { CustomProvider } from '@/stores/customProviders';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';

import {
  getAspectRatioPreset,
  getVisibleCustomProviderModels,
  IMAGE_ASPECT_RATIOS,
  IMAGE_COUNTS,
  IMAGE_RESOLUTIONS,
  readFileAsDataUrl,
  VIDEO_ASPECT_RATIOS,
} from './media-studio-helpers';

/**
 * 基于 CSS Grid `.claw-accordion` + 180ms 延迟卸载的内联高度折叠容器：
 * 展开时同步挂载节点并在下一帧平滑展开，收起时平滑收缩淡出后卸载。
 */
function AnimatedInlineTray({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(open);
  const lastContentRef = useRef<ReactNode>(children);

  if (open) {
    lastContentRef.current = children;
  }

  useEffect(() => {
    if (open) {
      setMounted(true);
      const frameId = window.requestAnimationFrame(() => {
        setEntered(true);
      });
      return () => window.cancelAnimationFrame(frameId);
    }

    setEntered(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open && !mounted) {
    return null;
  }

  const visuallyOpen = open && entered;

  return (
    <div
      className="claw-accordion"
      data-open={visuallyOpen ? 'true' : 'false'}
      aria-hidden={!open || undefined}
    >
      <div className="claw-accordion-inner">
        {open ? children : lastContentRef.current}
      </div>
    </div>
  );
}

export interface MediaCapsuleComposerProps {
  activeTab: MediaKind;
  submitting: boolean;
  polishing?: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  enabledCustomProviders: readonly CustomProvider[];
  providerCustomModels?: Readonly<Record<string, readonly string[]>>;
  providerHiddenModels?: Readonly<Record<string, readonly string[]>>;
  // Notices & errors
  visibleError: string | null;
  formError: string | null;
  notice: string | null;
  onDismissVisibleError: () => void;
  onDismissFormError: () => void;
  onFormError: (message: string | null) => void;
  // Prompt & actions
  prompt: string;
  onChangePrompt: (val: string) => void;
  onPolish: () => Promise<void> | void;
  onSubmit: () => Promise<void> | void;
  // Image parameters
  imageProvider: string;
  imageModel: string;
  imageAspectRatio: string;
  imageResolution: string;
  imageCount: number;
  negativePrompt: string;
  sourceImageDataUrl: string | null;
  strength: number;
  onChangeImageProvider: (provider: string) => void;
  onChangeImageModel: (model: string, presetProvider?: string) => void;
  onChangeImageAspectRatio: (ratio: string) => void;
  onChangeImageResolution: (res: string) => void;
  onChangeImageCount: (count: number) => void;
  onChangeNegativePrompt: (val: string) => void;
  onChangeSourceImage: (dataUrl: string | null) => void;
  onChangeStrength: (val: number) => void;
  // Video parameters
  videoProvider: string;
  videoModel: string;
  videoAspectRatio: string;
  videoDurationSecs: number;
  videoResolution: string;
  cameraMotion: string | null;
  firstFrameDataUrl: string | null;
  firstFrameFromImageStudio: boolean;
  lastFrameDataUrl: string | null;
  onChangeVideoProvider: (provider: string) => void;
  onChangeVideoModel: (model: string, presetProvider?: string) => void;
  onChangeVideoAspectRatio: (ratio: string) => void;
  onChangeVideoDuration: (secs: number) => void;
  onChangeVideoResolution: (res: string) => void;
  onToggleCameraMotion: (motion: string) => void;
  onChangeFirstFrame: (dataUrl: string | null) => void;
  onChangeLastFrame: (dataUrl: string | null) => void;
}

/**
 * 居中 `max-w-3xl` 胶囊式媒体创作器（对齐现代 Cherry Studio Paintings & Chat 输入体验）：
 * - 顶部按需展开参考图+重绘强度条 / 视频首尾帧双槽位条 / 反向提示词内联行
 * - 中部双行自适应主提示词框（支持拖拽图片直传与 ⌘+Enter 快速提交）
 * - 底部触感胶囊参数栏（模型与服务商 Popover、画面比例 Popover、规格 Popover、运镜 Popover + AI 润色 + 主生成按钮）
 */
export function MediaCapsuleComposer({
  activeTab,
  submitting,
  polishing = false,
  textareaRef,
  enabledCustomProviders,
  providerCustomModels = {},
  providerHiddenModels = {},
  visibleError,
  formError,
  notice,
  onDismissVisibleError,
  onDismissFormError,
  onFormError,
  prompt,
  onChangePrompt,
  onPolish,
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
  const [composerDragOver, setComposerDragOver] = useState(false);

  // 当外部（做同款 / 设为参考图 / 以此图生视频）注入数据时自动保持对应内联条展开体验一致
  useEffect(() => {
    if (negativePrompt) {
      setNegativePromptOpen(true);
    }
  }, [negativePrompt]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(140, Math.max(44, el.scrollHeight));
    el.style.height = `${nextHeight}px`;
  }, [prompt, activeTab, textareaRef]);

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
    return getVisibleCustomProviderModels(
      provider,
      providerCustomModels,
      providerHiddenModels,
    );
  }, [
    activeProvider,
    enabledCustomProviders,
    isImage,
    providerCustomModels,
    providerHiddenModels,
  ]);

  const handleLoadFile = async (
    file: File | undefined,
    slot: 'image' | 'first' | 'last',
  ) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onFormError('请上传 PNG / JPG / WebP 等常见图片格式');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (slot === 'image') {
        onChangeSourceImage(dataUrl);
        setReferenceTrayOpen(true);
      } else if (slot === 'first') {
        onChangeFirstFrame(dataUrl);
        setFrameTrayOpen(true);
      } else {
        onChangeLastFrame(dataUrl);
        setFrameTrayOpen(true);
      }
      onFormError(null);
    } catch (err) {
      onFormError(err instanceof Error ? err.message : '图片读取失败');
    }
  };

  const handleComposerDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setComposerDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (isImage) {
      void handleLoadFile(file, 'image');
    } else if (!firstFrameDataUrl) {
      void handleLoadFile(file, 'first');
    } else {
      void handleLoadFile(file, 'last');
    }
  };

  const showImageReferenceTray = isImage && (Boolean(sourceImageDataUrl) || referenceTrayOpen);
  const showVideoFrameTray =
    !isImage && (Boolean(firstFrameDataUrl || lastFrameDataUrl) || frameTrayOpen);
  const showNegativeInput =
    isImage && (negativePromptOpen || negativePrompt.length > 0);

  const activeError = formError ?? visibleError;

  const imageResolutionIdx = Math.max(
    0,
    IMAGE_RESOLUTIONS.findIndex((res) => res.value === imageResolution),
  );
  const imageCountIdx = Math.max(
    0,
    IMAGE_COUNTS.findIndex((num) => num === imageCount),
  );
  const videoDurationIdx = Math.max(
    0,
    VIDEO_DURATIONS.findIndex((sec) => sec === videoDurationSecs),
  );
  const videoResolutionIdx = Math.max(
    0,
    VIDEO_RESOLUTIONS.findIndex((res) => res === videoResolution),
  );

  const pillBaseClass =
    'claw-press group inline-flex h-7 items-center gap-1 rounded-full border border-border/80 bg-muted/40 px-2 text-[11.5px] font-medium whitespace-nowrap text-foreground/85 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-border hover:bg-muted/80 hover:text-foreground data-[state=open]:border-primary/45 data-[state=open]:bg-primary/8 data-[state=open]:text-foreground @[600px]:gap-1.5 @[600px]:px-2.5 @[600px]:text-xs cursor-pointer';
  const pillActiveClass =
    'border-primary/45 bg-primary/10 text-primary hover:border-primary/60 hover:bg-primary/15 hover:text-primary';

  return (
    <div className="shrink-0 bg-background px-3.5 pt-1.5 pb-3 sm:px-4 sm:pt-2 sm:pb-3.5">
      {/* Hidden File Inputs */}
      <input
        ref={refInputRef}
        type="file"
        accept="image/*"
        aria-label="上传参考图文件"
        className="sr-only"
        onChange={(e) => {
          void handleLoadFile(e.target.files?.[0], 'image');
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
          void handleLoadFile(e.target.files?.[0], 'first');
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
          void handleLoadFile(e.target.files?.[0], 'last');
          e.target.value = '';
        }}
      />

      {/* Centered Notice / Error Banners */}
      <AnimatedInlineTray open={Boolean(activeError)}>
        {activeError && (
          <div className="mx-auto mb-2 max-w-3xl">
            <div
              key={activeError}
              role="alert"
              className="claw-panel-enter flex items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/8 px-3 py-1.5 text-xs text-destructive"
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
                className="claw-press rounded p-0.5 transition-colors hover:bg-destructive/15 cursor-pointer"
              >
                <XIcon className="size-3.5" />
              </button>
            </div>
          </div>
        )}
      </AnimatedInlineTray>

      <AnimatedInlineTray open={Boolean(notice)}>
        {notice && (
          <div className="mx-auto mb-2 max-w-3xl">
            <div
              key={notice}
              role="status"
              className="claw-panel-enter flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs text-primary"
            >
              <CheckCircle2Icon className="size-3.5 shrink-0" />
              <span className="truncate">{notice}</span>
            </div>
          </div>
        )}
      </AnimatedInlineTray>

      {/* Centered Capsule Card */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setComposerDragOver(true);
        }}
        onDragLeave={(e) => {
          const related = e.relatedTarget as Node | null;
          if (related && e.currentTarget.contains(related)) return;
          setComposerDragOver(false);
        }}
        onDrop={handleComposerDrop}
        className={cn(
          '@container mx-auto w-full max-w-3xl rounded-2xl border border-border bg-card p-2.5 shadow-xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12 @[600px]:p-3',
          composerDragOver && 'border-primary ring-2 ring-primary/20',
        )}
      >
        {/* Image Mode Inline Reference Tray */}
        <AnimatedInlineTray open={showImageReferenceTray}>
          <div
            key={sourceImageDataUrl ? 'ref-loaded' : 'ref-empty'}
            className="claw-panel-enter mb-2.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-muted/35 px-2.5 py-2"
          >
            {sourceImageDataUrl ? (
              <>
                <div className="flex items-center gap-2.5">
                  <div className="size-11 shrink-0 overflow-hidden rounded-lg border border-primary/40 bg-background">
                    <img
                      src={sourceImageDataUrl}
                      alt="参考图预览"
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-xs font-medium text-foreground">图生图参考</p>
                    <button
                      type="button"
                      onClick={() => refInputRef.current?.click()}
                      className="text-[11px] text-primary hover:underline cursor-pointer"
                    >
                      更换图片
                    </button>
                  </div>
                </div>

                <div className="flex min-w-[180px] flex-1 items-center justify-end gap-2.5">
                  <Label
                    htmlFor="capsule-i2i-strength"
                    className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground"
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
                    className="h-1.5 w-28 accent-primary cursor-pointer sm:w-36"
                  />
                  <span className="w-8 font-mono text-xs font-medium text-primary tabular-nums">
                    {strength.toFixed(2)}
                  </span>
                  <button
                    type="button"
                    aria-label="移除参考图"
                    onClick={() => {
                      onChangeSourceImage(null);
                      setReferenceTrayOpen(false);
                    }}
                    className="claw-press flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive cursor-pointer"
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
                  onClick={() => refInputRef.current?.click()}
                  className="claw-press flex flex-1 items-center gap-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                >
                  <span className="flex size-9 items-center justify-center rounded-lg border border-dashed border-border bg-background text-primary">
                    <ImagePlusIcon className="size-4" />
                  </span>
                  <span>点击选择参考图，或直接将图片拖入输入框开启图生图</span>
                </button>
                <button
                  type="button"
                  aria-label="关闭参考图栏"
                  onClick={() => setReferenceTrayOpen(false)}
                  className="claw-press flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted cursor-pointer"
                >
                  <XIcon className="size-3.5" />
                </button>
              </>
            )}
          </div>
        </AnimatedInlineTray>

        {/* Video Mode Inline 2-Slot First / Last Frame Strip */}
        <AnimatedInlineTray open={showVideoFrameTray}>
          <div className="claw-panel-enter mb-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-border/75 bg-muted/35 p-2">
            {/* Slot 1: First Frame */}
            {firstFrameDataUrl ? (
              <div
                key="first-frame-filled"
                className="claw-panel-enter flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-primary/40 bg-background px-2 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div className="size-11 shrink-0 overflow-hidden rounded-md bg-muted">
                    <img
                      src={firstFrameDataUrl}
                      alt="首帧参考图"
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        首帧参考图
                      </span>
                      {firstFrameFromImageStudio && (
                        <span className="rounded-full bg-primary/12 px-1.5 py-0.2 text-[10px] font-medium text-primary">
                          来自生图
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => firstFrameInputRef.current?.click()}
                      className="text-[11px] text-muted-foreground hover:text-primary cursor-pointer"
                    >
                      更换首帧
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="移除首帧参考图"
                  onClick={() => onChangeFirstFrame(null)}
                  className="claw-press flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive cursor-pointer"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ) : (
              <button
                key="first-frame-empty"
                type="button"
                onClick={() => firstFrameInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleLoadFile(e.dataTransfer.files?.[0], 'first');
                }}
                className="claw-press flex h-14 min-w-[160px] flex-1 items-center gap-2 rounded-lg border border-dashed border-border bg-background/70 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground cursor-pointer"
              >
                <PlusIcon className="size-4 text-primary" />
                <span>首帧参考图</span>
              </button>
            )}

            {/* Slot 2: Last Frame */}
            {lastFrameDataUrl ? (
              <div
                key="last-frame-filled"
                className="claw-panel-enter flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-primary/40 bg-background px-2 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <div className="size-11 shrink-0 overflow-hidden rounded-md bg-muted">
                    <img
                      src={lastFrameDataUrl}
                      alt="尾帧参考图"
                      className="size-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <span className="block text-xs font-medium text-foreground">
                      尾帧（可选）
                    </span>
                    <button
                      type="button"
                      onClick={() => lastFrameInputRef.current?.click()}
                      className="text-[11px] text-muted-foreground hover:text-primary cursor-pointer"
                    >
                      更换尾帧
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="移除尾帧参考图"
                  onClick={() => onChangeLastFrame(null)}
                  className="claw-press flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive cursor-pointer"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ) : (
              <button
                key="last-frame-empty"
                type="button"
                onClick={() => lastFrameInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleLoadFile(e.dataTransfer.files?.[0], 'last');
                }}
                className="claw-press flex h-14 min-w-[160px] flex-1 items-center gap-2 rounded-lg border border-dashed border-border bg-background/70 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground cursor-pointer"
              >
                <PlusIcon className="size-4 text-muted-foreground" />
                <span>尾帧（可选）</span>
              </button>
            )}

            {!firstFrameDataUrl && !lastFrameDataUrl && (
              <button
                type="button"
                aria-label="关闭首尾帧栏"
                onClick={() => setFrameTrayOpen(false)}
                className="claw-press flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted cursor-pointer"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
        </AnimatedInlineTray>

        {/* Collapsible Inline Negative Prompt Input (Image Mode) */}
        <AnimatedInlineTray open={showNegativeInput}>
          <div className="claw-panel-enter mb-2 flex items-center gap-2 rounded-xl border border-border/75 bg-muted/30 px-2.5 py-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <BanIcon className="size-3" />
              反向词
            </span>
            <input
              type="text"
              aria-label="反向提示词"
              value={negativePrompt}
              onChange={(e) => onChangeNegativePrompt(e.target.value)}
              placeholder="排除元素：模糊、畸变、水印、低画质…"
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
            />
            <button
              type="button"
              aria-label="清空并收起反向提示词"
              onClick={() => {
                onChangeNegativePrompt('');
                setNegativePromptOpen(false);
              }}
              className="claw-press flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        </AnimatedInlineTray>

        {/* Main Prompt Textarea */}
        <textarea
          ref={textareaRef}
          rows={2}
          aria-label={isImage ? '画面描述' : '分镜描述'}
          value={prompt}
          onChange={(e) => onChangePrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void onSubmit();
            }
          }}
          placeholder={
            isImage
              ? '描述画面主体、光影与材质风格…（可拖入参考图，⌘+Enter 生成）'
              : '描述镜头主体、动态与光影节奏…（可拖入首尾帧，⌘+Enter 提交）'
          }
          className="min-h-[44px] max-h-[140px] w-full resize-none border-0 bg-transparent text-[13px] leading-[21px] text-foreground placeholder:text-muted-foreground/75 focus:outline-none"
        />

        {/* Tactile Bottom Parameter Pill Bar */}
        <div
          key={activeTab}
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-1.5 pt-1.5 @[600px]:gap-2 @[600px]:pt-2"
        >
          {/* Left Parameter Pills */}
          <div className="flex flex-wrap items-center gap-1 @[600px]:gap-1.5">
            {/* 1. Model & Provider Popover Pill */}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="选择生成模型"
                  className={pillBaseClass}
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="max-w-[112px] truncate font-mono text-[11.5px] @[600px]:max-w-[164px]">
                    {activeModel || '未选模型'}
                  </span>
                  <ChevronDownIcon className="size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                side="top"
                sideOffset={8}
                className="w-80 space-y-3 rounded-xl p-3.5"
              >
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-foreground/90">
                    服务商
                  </Label>
                  {isImage ? (
                    <Select
                      value={imageProvider}
                      onValueChange={onChangeImageProvider}
                    >
                      <SelectTrigger
                        aria-label="服务商"
                        className="h-8.5 bg-background text-xs"
                      >
                        <SelectValue placeholder="选择服务商" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="openai">OpenAI（兼容标准接口）</SelectItem>
                        <SelectItem value="minimaxi">MiniMax（Image-01）</SelectItem>
                        {enabledCustomProviders.map((cp) => (
                          <SelectItem key={cp.id} value={cp.id}>
                            {cp.name}（自定义中转）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Select
                      value={videoProvider}
                      onValueChange={onChangeVideoProvider}
                    >
                      <SelectTrigger
                        aria-label="服务商"
                        className="h-8.5 bg-background text-xs"
                      >
                        <SelectValue placeholder="选择服务商" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="minimaxi">MiniMax（海螺视频）</SelectItem>
                        <SelectItem value="openai">OpenAI / 兼容视频接口</SelectItem>
                        {enabledCustomProviders.map((cp) => (
                          <SelectItem key={cp.id} value={cp.id}>
                            {cp.name}（自定义中转）
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>

                {/* Synced Custom Relay Models */}
                {selectedCustomModels.length > 0 && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-primary">
                      当前中转站可用模型 ({selectedCustomModels.length})
                    </span>
                    <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                      {selectedCustomModels.map((modelId) => {
                        const active = activeModel === modelId;
                        return (
                          <button
                            key={modelId}
                            type="button"
                            onClick={() =>
                              isImage
                                ? onChangeImageModel(modelId)
                                : onChangeVideoModel(modelId)
                            }
                            className={cn(
                              'claw-press rounded-md border px-2 py-0.5 font-mono text-[11px] transition-all duration-150 cursor-pointer',
                              active
                                ? 'border-primary bg-primary/10 font-medium text-primary'
                                : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                            )}
                          >
                            {modelId}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Recommended Model Presets */}
                <div className="space-y-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    推荐预设模型
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {(isImage ? PRESET_IMAGE_MODELS : PRESET_VIDEO_MODELS).map(
                      (chip) => {
                        const active = activeModel === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            title={chip.description}
                            onClick={() =>
                              isImage
                                ? onChangeImageModel(chip.id, chip.provider)
                                : onChangeVideoModel(chip.id, chip.provider)
                            }
                            className={cn(
                              'claw-press inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-all duration-150 cursor-pointer',
                              active
                                ? 'border-primary bg-primary/10 font-medium text-primary'
                                : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                            )}
                          >
                            <span>{chip.id}</span>
                            {chip.badge && (
                              <Badge
                                variant="secondary"
                                className="h-3.5 px-1 py-0 font-sans text-[9px]"
                              >
                                {chip.badge}
                              </Badge>
                            )}
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>

                {/* Custom Model ID Input */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <Label
                      htmlFor="capsule-custom-model-id"
                      className="text-xs font-semibold text-foreground/90"
                    >
                      模型 ID
                    </Label>
                    <span className="text-[10px] text-muted-foreground">
                      支持任意中转模型 ID
                    </span>
                  </div>
                  <Input
                    id="capsule-custom-model-id"
                    aria-label="模型 ID"
                    value={activeModel}
                    onChange={(e) =>
                      isImage
                        ? onChangeImageModel(e.target.value)
                        : onChangeVideoModel(e.target.value)
                    }
                    placeholder={
                      isImage
                        ? '如 qwen-image-2.0 / gpt-image-1'
                        : '如 wan3.0-video / MiniMax-Hailuo-02'
                    }
                    className="h-8 bg-background font-mono text-xs"
                  />
                </div>
              </PopoverContent>
            </Popover>

            {/* 2. Aspect Ratio Popover Pill */}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="选择画面比例"
                  className={pillBaseClass}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${Math.max(8, Math.round(currentRatioPreset.rectWidth * 0.65))}px`,
                      height: `${Math.max(8, Math.round(currentRatioPreset.rectHeight * 0.65))}px`,
                    }}
                    className="inline-block rounded-[2px] border-[1.5px] border-current opacity-80 transition-all duration-150"
                  />
                  <span className="font-mono text-[11.5px] tabular-nums">
                    {activeAspectRatio}
                  </span>
                  <ChevronDownIcon className="size-3 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                side="top"
                sideOffset={8}
                className="w-64 space-y-2 rounded-xl p-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-foreground/90">
                    画面比例
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {activeAspectRatio}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {ratioPresets.map((ratio) => {
                    const active = activeAspectRatio === ratio.value;
                    return (
                      <button
                        key={ratio.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          isImage
                            ? onChangeImageAspectRatio(ratio.value)
                            : onChangeVideoAspectRatio(ratio.value)
                        }
                        className={cn(
                          'claw-press flex flex-col items-center justify-center gap-1 rounded-lg border py-2 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] cursor-pointer',
                          active
                            ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                            : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                        )}
                      >
                        <span className="flex h-4.5 items-center justify-center">
                          <span
                            aria-hidden="true"
                            style={{
                              width: `${Math.round(ratio.rectWidth * 0.85)}px`,
                              height: `${Math.round(ratio.rectHeight * 0.85)}px`,
                            }}
                            className={cn(
                              'block rounded-[2px] border-[1.5px] transition-colors duration-150',
                              active
                                ? 'border-primary bg-primary/20'
                                : 'border-current/70 bg-muted/60',
                            )}
                          />
                        </span>
                        <span className="font-mono text-[11px] font-medium tabular-nums">
                          {ratio.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>

            {/* 3. Quality / Duration Popover Pill */}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={isImage ? '清晰度与数量' : '时长与清晰度'}
                  className={pillBaseClass}
                >
                  <span className="font-mono text-[11.5px] tabular-nums">
                    {isImage
                      ? `${imageResolution} · ${imageCount}张`
                      : `${videoDurationSecs}s · ${videoResolution}`}
                  </span>
                  <ChevronDownIcon className="size-3 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                side="top"
                sideOffset={8}
                className="w-60 space-y-3 rounded-xl p-3"
              >
                {isImage ? (
                  <>
                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-foreground/90">
                        输出清晰度
                      </span>
                      <div className="relative isolate grid grid-cols-2 rounded-lg bg-muted/55 p-0.5">
                        <span
                          aria-hidden="true"
                          style={{
                            transform: `translate3d(${imageResolutionIdx * 100}%, 0, 0)`,
                          }}
                          className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated"
                        />
                        {IMAGE_RESOLUTIONS.map((res) => {
                          const active = imageResolution === res.value;
                          return (
                            <button
                              key={res.value}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onChangeImageResolution(res.value)}
                              className={cn(
                                'claw-press relative z-10 h-7 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer',
                                active
                                  ? 'text-foreground'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {res.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-foreground/90">
                        生成数量
                      </span>
                      <div className="relative isolate grid grid-cols-3 rounded-lg bg-muted/55 p-0.5">
                        <span
                          aria-hidden="true"
                          style={{
                            transform: `translate3d(${imageCountIdx * 100}%, 0, 0)`,
                          }}
                          className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated"
                        />
                        {IMAGE_COUNTS.map((num) => {
                          const active = imageCount === num;
                          return (
                            <button
                              key={num}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onChangeImageCount(num)}
                              className={cn(
                                'claw-press relative z-10 h-7 rounded-md font-mono text-xs font-medium transition-colors duration-150 tabular-nums cursor-pointer',
                                active
                                  ? 'text-foreground'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {num}张
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-foreground/90">
                        视频时长
                      </span>
                      <div className="relative isolate grid grid-cols-3 rounded-lg bg-muted/55 p-0.5">
                        <span
                          aria-hidden="true"
                          style={{
                            transform: `translate3d(${videoDurationIdx * 100}%, 0, 0)`,
                          }}
                          className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated"
                        />
                        {VIDEO_DURATIONS.map((sec) => {
                          const active = videoDurationSecs === sec;
                          return (
                            <button
                              key={sec}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onChangeVideoDuration(sec)}
                              className={cn(
                                'claw-press relative z-10 h-7 rounded-md font-mono text-xs font-medium transition-colors duration-150 tabular-nums cursor-pointer',
                                active
                                  ? 'text-foreground'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {sec}s
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-foreground/90">
                        清晰度
                      </span>
                      <div className="relative isolate grid grid-cols-2 rounded-lg bg-muted/55 p-0.5">
                        <span
                          aria-hidden="true"
                          style={{
                            transform: `translate3d(${videoResolutionIdx * 100}%, 0, 0)`,
                          }}
                          className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated"
                        />
                        {VIDEO_RESOLUTIONS.map((res) => {
                          const active = videoResolution === res;
                          return (
                            <button
                              key={res}
                              type="button"
                              aria-pressed={active}
                              onClick={() => onChangeVideoResolution(res)}
                              className={cn(
                                'claw-press relative z-10 h-7 rounded-md font-mono text-xs font-medium transition-colors duration-150 tabular-nums cursor-pointer',
                                active
                                  ? 'text-foreground'
                                  : 'text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {res}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
              </PopoverContent>
            </Popover>

            {/* 4. Modality-Specific Extra Pills */}
            {isImage ? (
              <>
                <button
                  type="button"
                  aria-pressed={Boolean(sourceImageDataUrl) || referenceTrayOpen}
                  onClick={() => {
                    if (sourceImageDataUrl) {
                      setReferenceTrayOpen((prev) => !prev);
                    } else if (!referenceTrayOpen) {
                      setReferenceTrayOpen(true);
                      refInputRef.current?.click();
                    } else {
                      setReferenceTrayOpen(false);
                    }
                  }}
                  className={cn(
                    pillBaseClass,
                    sourceImageDataUrl && pillActiveClass,
                  )}
                >
                  <ImagePlusIcon className="size-3.5" />
                  <span>参考图</span>
                </button>

                <button
                  type="button"
                  aria-pressed={showNegativeInput}
                  onClick={() => setNegativePromptOpen((prev) => !prev)}
                  className={cn(
                    pillBaseClass,
                    negativePrompt.trim().length > 0 && pillActiveClass,
                  )}
                >
                  <BanIcon className="size-3" />
                  <span>反向词</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-pressed={
                    Boolean(firstFrameDataUrl || lastFrameDataUrl) || frameTrayOpen
                  }
                  onClick={() => setFrameTrayOpen((prev) => !prev)}
                  className={cn(
                    pillBaseClass,
                    (firstFrameDataUrl || lastFrameDataUrl) && pillActiveClass,
                  )}
                >
                  <FrameIcon className="size-3.5" />
                  <span>首尾帧</span>
                </button>

                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="选择运镜指令"
                      className={cn(pillBaseClass, cameraMotion && pillActiveClass)}
                    >
                      <CameraIcon className="size-3.5 shrink-0" />
                      <span className="max-w-[84px] truncate @[600px]:max-w-none">
                        运镜{cameraMotion ? ` · ${cameraMotion}` : ''}
                      </span>
                      <ChevronDownIcon className="size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    side="top"
                    sideOffset={8}
                    className="w-60 space-y-2.5 rounded-xl p-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-foreground/90">
                        镜头运动指令
                      </span>
                      {cameraMotion && (
                        <button
                          type="button"
                          onClick={() => onToggleCameraMotion(cameraMotion)}
                          className="claw-press text-[11px] text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                        >
                          清除
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {VIDEO_CAMERA_MOTIONS.map((motion) => {
                        const active = cameraMotion === motion;
                        return (
                          <button
                            key={motion}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onToggleCameraMotion(motion)}
                            className={cn(
                              'claw-press rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all duration-150 cursor-pointer',
                              active
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                            )}
                          >
                            {motion}
                          </button>
                        );
                      })}
                    </div>
                  </PopoverContent>
                </Popover>
              </>
            )}
          </div>

          {/* Right Actions: AI Polish + Primary Emerald Generate CTA */}
          <div className="ml-auto flex shrink-0 items-center gap-1 @[600px]:gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={polishing || submitting}
              aria-label="AI 润色"
              title="AI 润色提示词"
              onClick={() => void onPolish()}
              className="h-7 gap-1 rounded-full px-2 text-xs whitespace-nowrap text-muted-foreground hover:bg-primary/10 hover:text-primary @[600px]:h-8 @[600px]:px-2.5"
            >
              {polishing ? (
                <Spinner className="size-3.5 shrink-0 text-primary" />
              ) : (
                <SparklesIcon className="size-3.5 shrink-0 text-primary" />
              )}
              <span>{polishing ? '润色中…' : 'AI 润色'}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => void onSubmit()}
              className="h-7 gap-1.5 rounded-xl bg-primary px-3 text-xs font-medium whitespace-nowrap text-primary-foreground shadow-2xs hover:bg-primary/90 @[600px]:h-8 @[600px]:px-3.5"
            >
              {submitting ? (
                <>
                  <Spinner className="size-3.5" />
                  <span>{isImage ? '生成中…' : '提交中…'}</span>
                </>
              ) : isImage ? (
                <>
                  <ImageIcon className="size-3.5" />
                  <span>生成图片</span>
                </>
              ) : (
                <>
                  <FilmIcon className="size-3.5" />
                  <span>生成视频</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
