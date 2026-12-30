import {
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircleIcon,
  ArrowLeftRightIcon,
  BanIcon,
  CameraIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardIcon,
  EraserIcon,
  FilmIcon,
  FrameIcon,
  ImageIcon,
  ImagePlusIcon,
  Link2Icon,
  Maximize2Icon,
  Minimize2Icon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UploadIcon,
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
import {
  detectPromptAspectRatio,
  fetchImageUrlAsDataUrl,
  inspectPasteEvent,
  readSmartClipboard,
  type ClipboardImagePayload,
  type ClipboardSnapshot,
} from '@/lib/clipboard';
import type { MediaPolishStyle } from '@/lib/media';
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

/** 历史画廊可供快速复用为参考图或视频首尾帧的条目。 */
export interface GalleryImageOption {
  id: string;
  url: string;
  prompt: string;
  model: string;
  aspectRatio: string;
}

/** 非破坏性 AI 润色预览建议。 */
export interface MediaPolishSuggestion {
  kind: MediaKind;
  style: MediaPolishStyle;
  prompt: string;
  usedLlm: boolean;
  originalPrompt: string;
}

const POLISH_STYLE_OPTIONS: ReadonlyArray<{
  value: MediaPolishStyle;
  label: string;
  description: string;
}> = [
  { value: 'auto', label: '智能优化', description: '综合构图、光影与材质层次' },
  { value: 'cinematic', label: '电影写实', description: '电影镜头焦段、氛围光与胶片感' },
  { value: 'commercial', label: '商业摄影', description: '棚拍布光、干净质感与产品细节' },
  { value: 'concept', label: '概念原画', description: '艺术张力、风格化与场景世界观' },
  { value: 'concise', label: '精简提炼', description: '剔除冗余，保留核心视觉关键词' },
] as const;

type PasteChoiceState =
  | { kind: 'image-loaded-undo'; image: ClipboardImagePayload }
  | { kind: 'image-conflict'; image: ClipboardImagePayload }
  | { kind: 'video-image-choice'; image: ClipboardImagePayload }
  | { kind: 'image-url'; url: string; previousPrompt: string }
  | { kind: 'long-text'; pastedText: string; previousPrompt: string };

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getPolishStyleLabel(style: MediaPolishStyle): string {
  return (
    POLISH_STYLE_OPTIONS.find((item) => item.value === style)?.label ?? '智能优化'
  );
}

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
  recentGalleryImages?: readonly GalleryImageOption[];
  // Notices & errors
  visibleError: string | null;
  formError: string | null;
  notice: string | null;
  onDismissVisibleError: () => void;
  onDismissFormError: () => void;
  onFormError: (message: string | null) => void;
  onNotice?: (message: string) => void;
  // Prompt & non-destructive AI polish
  prompt: string;
  onChangePrompt: (val: string) => void;
  polishStyle: MediaPolishStyle;
  onChangePolishStyle: (style: MediaPolishStyle) => void;
  onPolish: (styleOverride?: MediaPolishStyle) => Promise<void> | void;
  polishSuggestion: MediaPolishSuggestion | null;
  onAcceptPolish: () => void;
  onAppendPolish: () => void;
  onRetryPolish: () => void;
  onDismissPolish: () => void;
  canUndoPolish: boolean;
  onUndoPolish: () => void;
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
  onHandoffToVideoFrame: (dataUrl: string) => void;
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
  onSwapVideoFrames: () => void;
}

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
  const clipboardReqIdRef = useRef(0);

  const [referenceTrayOpen, setReferenceTrayOpen] = useState(false);
  const [negativePromptOpen, setNegativePromptOpen] = useState(false);
  const [frameTrayOpen, setFrameTrayOpen] = useState(false);
  const [composerDragOver, setComposerDragOver] = useState(false);

  // Composer ergonomics state
  const [editorExpanded, setEditorExpanded] = useState(false);
  const [undoClearPrompt, setUndoClearPrompt] = useState<string | null>(null);
  const [dismissedRatioKey, setDismissedRatioKey] = useState<string | null>(null);

  // Smart clipboard & multi-source pickers state
  const [clipboardPopoverOpen, setClipboardPopoverOpen] = useState(false);
  const [clipboardLoading, setClipboardLoading] = useState(false);
  const [clipboardSnapshot, setClipboardSnapshot] =
    useState<ClipboardSnapshot | null>(null);
  const [fetchingImageUrl, setFetchingImageUrl] = useState(false);
  const [pasteChoice, setPasteChoice] = useState<PasteChoiceState | null>(null);

  const [refSourcePopoverOpen, setRefSourcePopoverOpen] = useState(false);
  const [frameSourcePopoverOpen, setFrameSourcePopoverOpen] = useState(false);
  const [videoPickerTarget, setVideoPickerTarget] = useState<'first' | 'last'>('first');
  const [sourceClipboardBusy, setSourceClipboardBusy] = useState(false);
  const [sourceClipboardHint, setSourceClipboardHint] = useState<string | null>(null);
  const [polishMenuOpen, setPolishMenuOpen] = useState(false);

  // 切换模态时清理临时交互条与弹窗，避免跨模态误操作
  useEffect(() => {
    setPasteChoice(null);
    setUndoClearPrompt(null);
    setClipboardPopoverOpen(false);
    setRefSourcePopoverOpen(false);
    setFrameSourcePopoverOpen(false);
    setSourceClipboardHint(null);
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

  const allowedRatios = useMemo(
    () => ratioPresets.map((ratio) => ratio.value),
    [ratioPresets],
  );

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

  const refreshClipboardSnapshot = useCallback(async () => {
    const reqId = ++clipboardReqIdRef.current;
    setClipboardLoading(true);
    try {
      const snap = await readSmartClipboard();
      if (clipboardReqIdRef.current === reqId) {
        setClipboardSnapshot(snap);
      }
    } catch {
      if (clipboardReqIdRef.current === reqId) {
        setClipboardSnapshot({
          kind: 'empty',
          image: null,
          files: [],
          text: null,
          urls: [],
          isImageUrl: false,
          lineCount: 0,
          charCount: 0,
        });
      }
    } finally {
      if (clipboardReqIdRef.current === reqId) {
        setClipboardLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (clipboardPopoverOpen) {
      void refreshClipboardSnapshot();
    }
  }, [clipboardPopoverOpen, refreshClipboardSnapshot]);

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

  const applyImageToSlot = useCallback(
    (dataUrl: string, slot: 'image' | 'first' | 'last', noticeText?: string) => {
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
      if (noticeText) {
        onNotice?.(noticeText);
      }
    },
    [
      onChangeFirstFrame,
      onChangeLastFrame,
      onChangeSourceImage,
      onFormError,
      onNotice,
    ],
  );

  const handleIncomingClipboardImage = useCallback(
    (image: ClipboardImagePayload) => {
      if (isImage) {
        if (!sourceImageDataUrl) {
          onChangeSourceImage(image.dataUrl);
          setReferenceTrayOpen(true);
          onFormError(null);
          setPasteChoice({ kind: 'image-loaded-undo', image });
        } else {
          setPasteChoice({ kind: 'image-conflict', image });
        }
        return;
      }
      setPasteChoice({ kind: 'video-image-choice', image });
    },
    [isImage, onChangeSourceImage, onFormError, sourceImageDataUrl],
  );

  const handleFetchImageUrlToSlot = useCallback(
    async (
      url: string,
      slot: 'image' | 'first' | 'last',
      restorePrompt?: string,
    ) => {
      setFetchingImageUrl(true);
      onFormError(null);
      try {
        const fetched = await fetchImageUrlAsDataUrl(url);
        applyImageToSlot(
          fetched.dataUrl,
          slot,
          slot === 'image'
            ? '已拉取图片链接设为参考图'
            : slot === 'first'
              ? '已拉取图片链接设为首帧'
              : '已拉取图片链接设为尾帧',
        );
        if (restorePrompt !== undefined) {
          onChangePrompt(restorePrompt);
        }
        setPasteChoice(null);
        setClipboardPopoverOpen(false);
        setRefSourcePopoverOpen(false);
        setFrameSourcePopoverOpen(false);
      } catch (err) {
        onFormError(
          err instanceof Error ? `图片链接拉取失败：${err.message}` : '图片链接拉取失败',
        );
      } finally {
        setFetchingImageUrl(false);
      }
    },
    [applyImageToSlot, onChangePrompt, onFormError],
  );

  const handleReadClipboardForSlot = useCallback(
    async (slot: 'image' | 'first' | 'last') => {
      setSourceClipboardBusy(true);
      setSourceClipboardHint(null);
      try {
        const snap = await readSmartClipboard();
        if (snap.image) {
          applyImageToSlot(
            snap.image.dataUrl,
            slot,
            slot === 'image'
              ? '已从剪贴板载入参考图'
              : slot === 'first'
                ? '已从剪贴板载入首帧参考图'
                : '已从剪贴板载入尾帧参考图',
          );
          setRefSourcePopoverOpen(false);
          setFrameSourcePopoverOpen(false);
          return;
        }
        if (snap.isImageUrl && snap.urls[0]) {
          await handleFetchImageUrlToSlot(snap.urls[0], slot);
          return;
        }
        setSourceClipboardHint('剪贴板未检测到图片或图片链接，请先截图或复制图片');
      } catch {
        setSourceClipboardHint('剪贴板读取失败，请检查系统剪贴板权限');
      } finally {
        setSourceClipboardBusy(false);
      }
    },
    [applyImageToSlot, handleFetchImageUrlToSlot],
  );

  const handleSmartPaste = useCallback(
    (e: ClipboardEvent<HTMLElement>) => {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === 'INPUT') {
        return;
      }

      const inspection = inspectPasteEvent(e);

      // 1. Direct clipboard image file(s)
      if (inspection.images.length > 0) {
        e.preventDefault();
        const file = inspection.images[0]!;
        void readFileAsDataUrl(file)
          .then((dataUrl) => {
            handleIncomingClipboardImage({
              dataUrl,
              mimeType: file.type || 'image/png',
              sizeBytes: file.size,
              sourceName: file.name || '剪贴板图片',
            });
          })
          .catch((err) => {
            onFormError(err instanceof Error ? err.message : '剪贴板图片读取失败');
          });
        return;
      }

      // 2. Text / URL in clipboardData
      const rawText = inspection.text;
      if (rawText.trim().length > 0) {
        if (inspection.snapshot.isImageUrl && inspection.snapshot.urls[0]) {
          const url = inspection.snapshot.urls[0];
          const previousPrompt = prompt;
          setPasteChoice({ kind: 'image-url', url, previousPrompt });
          return;
        }

        if (rawText.trim().length >= 80 && prompt.trim().length > 0) {
          e.preventDefault();
          const previousPrompt = prompt;
          const cleanPasted = rawText.trim();
          onChangePrompt(`${previousPrompt.trim()}\n${cleanPasted}`);
          setUndoClearPrompt(null);
          setPasteChoice({
            kind: 'long-text',
            pastedText: cleanPasted,
            previousPrompt,
          });
          return;
        }

        return;
      }

      // 3. Empty clipboardData fallback (macOS Finder copied image files / AppKit TIFF screenshots)
      if (inspection.files.length === 0) {
        void readSmartClipboard()
          .then((snap) => {
            if (snap.image) {
              handleIncomingClipboardImage(snap.image);
              return;
            }
            if (snap.isImageUrl && snap.urls[0]) {
              setPasteChoice({
                kind: 'image-url',
                url: snap.urls[0],
                previousPrompt: prompt,
              });
              return;
            }
            if (snap.text && snap.text.trim().length > 0) {
              const cleanText = snap.text.trim();
              if (cleanText.length >= 80 && prompt.trim().length > 0) {
                const previousPrompt = prompt;
                onChangePrompt(`${previousPrompt.trim()}\n${cleanText}`);
                setPasteChoice({
                  kind: 'long-text',
                  pastedText: cleanText,
                  previousPrompt,
                });
              } else {
                onChangePrompt(
                  prompt.trim() ? `${prompt.trim()}\n${cleanText}` : cleanText,
                );
              }
            }
          })
          .catch(() => {
            // 静默忽略空剪贴板或权限受限情况
          });
      }
    },
    [handleIncomingClipboardImage, onChangePrompt, onFormError, prompt],
  );

  const handleComposerDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setComposerDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (isImage) {
      void handleLoadFile(file, 'image');
    } else if (!firstFrameDataUrl) {
      void handleLoadFile(file, 'first');
    } else if (!lastFrameDataUrl) {
      void handleLoadFile(file, 'last');
    } else {
      void readFileAsDataUrl(file)
        .then((dataUrl) => {
          setPasteChoice({
            kind: 'video-image-choice',
            image: {
              dataUrl,
              mimeType: file.type || 'image/png',
              sizeBytes: file.size,
              sourceName: file.name || '拖入图片',
            },
          });
        })
        .catch((err) => {
          onFormError(err instanceof Error ? err.message : '图片读取失败');
        });
    }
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

  const handleAppendClipboardText = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const next = prompt.trim() ? `${prompt.trim()}\n${clean}` : clean;
    onChangePrompt(next);
    setUndoClearPrompt(null);
    setClipboardPopoverOpen(false);
    onNotice?.('已从剪贴板追加内容到提示词');
    textareaRef.current?.focus();
  };

  const handleReplaceClipboardText = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    onChangePrompt(clean);
    setUndoClearPrompt(null);
    setClipboardPopoverOpen(false);
    onNotice?.('已用剪贴板内容替换提示词');
    textareaRef.current?.focus();
  };

  const handleFillClipboardNegative = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    onChangeNegativePrompt(clean);
    setNegativePromptOpen(true);
    setClipboardPopoverOpen(false);
    onNotice?.('已将剪贴板内容填入反向词');
  };

  const showImageReferenceTray =
    isImage && (Boolean(sourceImageDataUrl) || referenceTrayOpen);
  const showVideoFrameTray =
    !isImage && (Boolean(firstFrameDataUrl || lastFrameDataUrl) || frameTrayOpen);
  const showNegativeInput =
    isImage && (negativePromptOpen || negativePrompt.length > 0);

  const activeError = formError ?? visibleError;
  const activePolishSuggestion =
    polishSuggestion && polishSuggestion.kind === activeTab
      ? polishSuggestion
      : null;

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
    'claw-press group inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border/80 bg-muted/40 px-2 text-[11.5px] font-medium whitespace-nowrap text-foreground/85 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-border hover:bg-muted/80 hover:text-foreground data-[state=open]:border-primary/45 data-[state=open]:bg-primary/8 data-[state=open]:text-foreground @[720px]:text-xs cursor-pointer';
  const pillActiveClass =
    'border-primary/45 bg-primary/10 text-primary hover:border-primary/60 hover:bg-primary/15 hover:text-primary';

  const renderSourceChoiceContent = (slot: 'image' | 'first' | 'last') => {
    const isVideoSlot = slot !== 'image';
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground/90">
            {isVideoSlot ? '选择首尾帧来源' : '选择参考图来源'}
          </span>
          {!isVideoSlot && sourceImageDataUrl && (
            <button
              type="button"
              onClick={() => {
                onChangeSourceImage(null);
                setReferenceTrayOpen(false);
                setRefSourcePopoverOpen(false);
              }}
              className="text-[11px] text-muted-foreground hover:text-destructive cursor-pointer"
            >
              移除当前参考图
            </button>
          )}
        </div>

        {isVideoSlot && (
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/55 p-0.5">
            <button
              type="button"
              aria-pressed={videoPickerTarget === 'first'}
              onClick={() => setVideoPickerTarget('first')}
              className={cn(
                'claw-press flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                videoPickerTarget === 'first'
                  ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>首帧</span>
              {firstFrameDataUrl && (
                <span className="size-1.5 rounded-full bg-primary" />
              )}
            </button>
            <button
              type="button"
              aria-pressed={videoPickerTarget === 'last'}
              onClick={() => setVideoPickerTarget('last')}
              className={cn(
                'claw-press flex h-7 items-center justify-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer',
                videoPickerTarget === 'last'
                  ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>尾帧（可选）</span>
              {lastFrameDataUrl && (
                <span className="size-1.5 rounded-full bg-primary" />
              )}
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={sourceClipboardBusy || fetchingImageUrl}
            onClick={() => void handleReadClipboardForSlot(slot)}
            className="claw-press flex flex-col items-start gap-1.5 rounded-xl border border-border/80 bg-muted/30 p-2.5 text-left transition-colors hover:border-primary/45 hover:bg-primary/6 cursor-pointer disabled:opacity-60"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary/12 text-primary">
              {sourceClipboardBusy || fetchingImageUrl ? (
                <Spinner className="size-3.5" />
              ) : (
                <ClipboardIcon className="size-3.5" />
              )}
            </span>
            <span className="text-xs font-medium text-foreground">
              从剪贴板读取图片
            </span>
            <span className="text-[10.5px] text-muted-foreground">
              截图、图片文件或链接
            </span>
          </button>

          <button
            type="button"
            aria-label={isVideoSlot ? undefined : '上传参考图'}
            onClick={() => {
              if (slot === 'image') {
                setRefSourcePopoverOpen(false);
                refInputRef.current?.click();
              } else if (slot === 'first') {
                setFrameSourcePopoverOpen(false);
                firstFrameInputRef.current?.click();
              } else {
                setFrameSourcePopoverOpen(false);
                lastFrameInputRef.current?.click();
              }
            }}
            className="claw-press flex flex-col items-start gap-1.5 rounded-xl border border-border/80 bg-muted/30 p-2.5 text-left transition-colors hover:border-primary/45 hover:bg-primary/6 cursor-pointer"
          >
            <span className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground/85">
              <UploadIcon className="size-3.5" />
            </span>
            <span className="text-xs font-medium text-foreground">
              从本地选择图片
            </span>
            <span className="text-[10.5px] text-muted-foreground">
              PNG / JPG / WebP
            </span>
          </button>
        </div>

        {sourceClipboardHint && (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            {sourceClipboardHint}
          </p>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              从历史画廊选用
            </span>
            {recentGalleryImages.length > 0 && (
              <span className="font-mono text-[10px] text-muted-foreground tabular-nums">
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
                    applyImageToSlot(
                      entry.url,
                      slot,
                      slot === 'image'
                        ? '已从历史画廊设为参考图'
                        : slot === 'first'
                          ? '已从历史画廊设为首帧'
                          : '已从历史画廊设为尾帧',
                    );
                    setRefSourcePopoverOpen(false);
                    setFrameSourcePopoverOpen(false);
                  }}
                  className="claw-press group relative size-12 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-muted transition-all hover:border-primary hover:ring-2 hover:ring-primary/25 cursor-pointer"
                >
                  <img
                    src={entry.url}
                    alt={entry.prompt}
                    className="size-full object-cover"
                  />
                </button>
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-border/80 px-2.5 py-2 text-[11px] text-muted-foreground">
              暂无历史生图作品，生成后可在此一键复用
            </p>
          )}
        </div>

        {isVideoSlot && (
          <div className="flex items-center justify-between border-t border-border/60 pt-2">
            <button
              type="button"
              onClick={() => {
                setFrameTrayOpen((prev) => !prev);
                setFrameSourcePopoverOpen(false);
              }}
              className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              {showVideoFrameTray ? '收起首尾帧托盘' : '展开首尾帧双槽托盘'}
            </button>
            {(firstFrameDataUrl || lastFrameDataUrl) && (
              <button
                type="button"
                onClick={() => {
                  onSwapVideoFrames();
                  setFrameSourcePopoverOpen(false);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline cursor-pointer"
              >
                <ArrowLeftRightIcon className="size-3" />
                <span>互换首尾帧</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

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
          <div className="mx-auto mb-2 max-w-[860px]">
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
          <div className="mx-auto mb-2 max-w-[860px]">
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

      {/* Non-Destructive AI Polish Preview & Comparison Card */}
      <AnimatedInlineTray open={Boolean(activePolishSuggestion)}>
        {activePolishSuggestion && (
          <div className="mx-auto mb-2 max-w-[860px]">
            <div
              data-testid="polish-suggestion-card"
              className="claw-panel-enter space-y-2 rounded-2xl border border-primary/30 bg-card/98 p-3 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <SparklesIcon className="size-3.5 text-primary" />
                  <span className="text-xs font-semibold text-foreground">
                    AI 润色建议
                  </span>
                  <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]">
                    {getPolishStyleLabel(activePolishSuggestion.style)}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      'h-4.5 px-1.5 text-[10px]',
                      activePolishSuggestion.usedLlm
                        ? 'border-primary/40 bg-primary/8 text-primary'
                        : 'text-muted-foreground',
                    )}
                  >
                    {activePolishSuggestion.usedLlm ? '模型润色' : '本地规则'}
                  </Badge>
                </div>

                {activePolishSuggestion.originalPrompt.trim().length > 0 && (
                  <span className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                    {activePolishSuggestion.originalPrompt.trim().length} 字 →{' '}
                    {activePolishSuggestion.prompt.length} 字
                  </span>
                )}
              </div>

              <div className="max-h-28 overflow-y-auto rounded-xl border border-border/65 bg-muted/35 px-3 py-2 text-xs leading-relaxed text-foreground">
                {activePolishSuggestion.prompt}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 gap-1 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                  onClick={onAcceptPolish}
                >
                  <CheckIcon className="size-3" />
                  <span>采用润色</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={onAppendPolish}
                >
                  追加补充
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={polishing}
                  className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={onRetryPolish}
                >
                  <RefreshCwIcon
                    className={cn('size-3', polishing && 'animate-spin')}
                  />
                  <span>换一版</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={onDismissPolish}
                >
                  放弃
                </Button>
              </div>
            </div>
          </div>
        )}
      </AnimatedInlineTray>

      {/* Smart Non-Destructive Paste Choice Bar */}
      <AnimatedInlineTray open={Boolean(pasteChoice)}>
        {pasteChoice && (
          <div className="mx-auto mb-2 max-w-[860px]">
            <div
              data-testid="media-paste-choice-bar"
              className="claw-panel-enter flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-primary/30 bg-card/98 px-3 py-2 shadow-xs"
            >
              {pasteChoice.kind === 'image-loaded-undo' && (
                <>
                  <div className="flex min-w-0 items-center gap-2.5">
                    <img
                      src={pasteChoice.image.dataUrl}
                      alt="剪贴板参考图"
                      className="size-9 shrink-0 rounded-lg border border-border/80 object-cover"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        已从剪贴板载入参考图
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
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
                        onChangeSourceImage(null);
                        onHandoffToVideoFrame(pasteChoice.image.dataUrl);
                        setPasteChoice(null);
                      }}
                    >
                      转去视频首帧
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        onChangeSourceImage(null);
                        setReferenceTrayOpen(false);
                        setPasteChoice(null);
                      }}
                    >
                      <RotateCcwIcon className="size-3" />
                      <span>撤销</span>
                    </Button>
                    <button
                      type="button"
                      aria-label="关闭剪贴板提示"
                      onClick={() => setPasteChoice(null)}
                      className="claw-press rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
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
                      className="size-10 shrink-0 rounded-lg border border-primary/35 object-cover"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        剪贴板检测到新图片
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        当前已有参考图，请选择处理方式
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                      onClick={() => {
                        applyImageToSlot(
                          pasteChoice.image.dataUrl,
                          'image',
                          '已替换为新的参考图',
                        );
                        setPasteChoice(null);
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
                        setPasteChoice(null);
                      }}
                    >
                      转去视频首帧
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setPasteChoice(null)}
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
                      className="size-10 shrink-0 rounded-lg border border-primary/35 object-cover"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        剪贴板检测到图片，选择填入位置
                      </p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {pasteChoice.image.sourceName}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                      onClick={() => {
                        applyImageToSlot(
                          pasteChoice.image.dataUrl,
                          'first',
                          firstFrameDataUrl ? '已替换视频首帧参考图' : '已设为视频首帧参考图',
                        );
                        setPasteChoice(null);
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
                        applyImageToSlot(
                          pasteChoice.image.dataUrl,
                          'last',
                          lastFrameDataUrl ? '已替换视频尾帧参考图' : '已设为视频尾帧参考图',
                        );
                        setPasteChoice(null);
                      }}
                    >
                      设为尾帧{lastFrameDataUrl ? '（替换）' : ''}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => setPasteChoice(null)}
                    >
                      忽略
                    </Button>
                  </div>
                </>
              )}

              {pasteChoice.kind === 'image-url' && (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Link2Icon className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-foreground">
                        检测到图片链接
                      </p>
                      <p className="max-w-[260px] truncate font-mono text-[11px] text-muted-foreground">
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
                        className="h-7 gap-1 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                        onClick={() =>
                          void handleFetchImageUrlToSlot(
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
                          className="h-7 gap-1 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                          onClick={() =>
                            void handleFetchImageUrlToSlot(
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
                            void handleFetchImageUrlToSlot(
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
                      className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        if (!prompt.includes(pasteChoice.url)) {
                          onChangePrompt(
                            prompt.trim()
                              ? `${prompt.trim()} ${pasteChoice.url}`
                              : pasteChoice.url,
                          );
                        }
                        setPasteChoice(null);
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
                    <p className="text-xs font-medium text-foreground">
                      已追加长文本（{pasteChoice.pastedText.length} 字），选择处理方式
                    </p>
                    <p className="max-w-[320px] truncate text-[11px] text-muted-foreground">
                      {pasteChoice.pastedText}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                      onClick={() => {
                        onChangePrompt(pasteChoice.pastedText);
                        setPasteChoice(null);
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
                      onClick={() => setPasteChoice(null)}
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
                          onChangeNegativePrompt(pasteChoice.pastedText);
                          setNegativePromptOpen(true);
                          setPasteChoice(null);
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
                      className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        onChangePrompt(pasteChoice.previousPrompt);
                        setPasteChoice(null);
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

      {/* Centered Capsule Card */}
      <div
        onPaste={handleSmartPaste}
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
          '@container mx-auto w-full max-w-[860px] rounded-2xl border border-border bg-card p-2.5 shadow-xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12 @[600px]:p-3',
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
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => refInputRef.current?.click()}
                        className="text-primary hover:underline cursor-pointer"
                      >
                        更换图片
                      </button>
                      <span className="text-border">·</span>
                      <button
                        type="button"
                        onClick={() => setRefSourcePopoverOpen(true)}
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
                  <span>点击选择参考图，或直接 ⌘V 粘贴 / 拖入图片开启图生图</span>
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
                className="claw-press flex h-14 min-w-[150px] flex-1 items-center gap-2 rounded-lg border border-dashed border-border bg-background/70 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground cursor-pointer"
              >
                <PlusIcon className="size-4 text-primary" />
                <span>首帧参考图</span>
              </button>
            )}

            {/* Tactile Swap First/Last Frame Button */}
            {(firstFrameDataUrl || lastFrameDataUrl) && (
              <button
                type="button"
                aria-label="互换首尾帧"
                onClick={onSwapVideoFrames}
                className="claw-press flex size-8 shrink-0 items-center justify-center rounded-full border border-border/80 bg-background text-muted-foreground shadow-2xs transition-colors hover:border-primary/50 hover:bg-primary/8 hover:text-primary cursor-pointer"
              >
                <ArrowLeftRightIcon className="size-3.5" />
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
                className="claw-press flex h-14 min-w-[150px] flex-1 items-center gap-2 rounded-lg border border-dashed border-border bg-background/70 px-3 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground cursor-pointer"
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

        {/* Quiet Top-Right Ergonomics Micro-Toolbar + Contextual Undo Strips */}
        <div className="mb-1 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {undoClearPrompt !== null ? (
              <div
                data-testid="undo-clear-banner"
                className="claw-panel-enter inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground"
              >
                <span>已清空</span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={handleUndoClearPrompt}
                  className="font-medium text-primary hover:underline cursor-pointer"
                >
                  撤销
                </button>
              </div>
            ) : canUndoPolish && !activePolishSuggestion ? (
              <button
                type="button"
                onClick={onUndoPolish}
                className="claw-panel-enter inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/14 cursor-pointer"
              >
                <RotateCcwIcon className="size-2.5" />
                <span>撤销润色</span>
              </button>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground/80">
            <span
              data-testid="prompt-char-count"
              className="font-mono tabular-nums"
            >
              {prompt.length} 字
            </span>

            <button
              type="button"
              aria-label={editorExpanded ? '收起编辑区' : '展开编辑区'}
              onClick={() => setEditorExpanded((prev) => !prev)}
              className="claw-press inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            >
              {editorExpanded ? (
                <Minimize2Icon className="size-3" />
              ) : (
                <Maximize2Icon className="size-3" />
              )}
            </button>

            {prompt.length > 0 && (
              <button
                type="button"
                aria-label="清空提示词"
                onClick={handleClearPrompt}
                className="claw-press inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
              >
                <EraserIcon className="size-3" />
              </button>
            )}
          </div>
        </div>

        {/* Main Prompt Textarea */}
        <textarea
          ref={textareaRef}
          rows={editorExpanded ? 5 : 2}
          aria-label={isImage ? '画面描述' : '分镜描述'}
          value={prompt}
          onChange={(e) => {
            if (undoClearPrompt !== null) {
              setUndoClearPrompt(null);
            }
            onChangePrompt(e.target.value);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              setPasteChoice(null);
              setUndoClearPrompt(null);
              void onSubmit();
            }
          }}
          placeholder={
            isImage
              ? '描述画面主体、光影与材质风格…（支持 ⌘V 粘贴图片/提示词，⌘+Enter 生成）'
              : '描述镜头主体、动态与光影节奏…（支持 ⌘V 粘贴首尾帧/提示词，⌘+Enter 提交）'
          }
          className={cn(
            'w-full resize-none border-0 bg-transparent text-[13px] leading-[21px] text-foreground placeholder:text-muted-foreground/75 focus:outline-none',
            editorExpanded
              ? 'min-h-[110px] max-h-[300px]'
              : 'min-h-[44px] max-h-[140px]',
          )}
        />

        {/* Smart Aspect-Ratio Suggestion Chip */}
        {showRatioSuggestion && detectedRatio && (
          <div
            data-testid="ratio-suggestion-chip"
            className="claw-panel-enter mt-1 flex items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/8 px-2.5 py-1 text-[11.5px]"
          >
            <button
              type="button"
              onClick={() => {
                if (isImage) onChangeImageAspectRatio(detectedRatio);
                else onChangeVideoAspectRatio(detectedRatio);
                onNotice?.(`已切换画面比例为 ${detectedRatio}`);
              }}
              className="flex min-w-0 items-center gap-1.5 font-medium text-primary hover:underline cursor-pointer"
            >
              <SparklesIcon className="size-3 shrink-0" />
              <span className="truncate">
                提示词提及 {detectedRatio} · 切换为 {detectedRatio}
              </span>
            </button>
            <button
              type="button"
              aria-label="忽略比例建议"
              onClick={() => setDismissedRatioKey(ratioSuggestionKey)}
              className="claw-press shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        )}

        {/* Tactile Bottom Parameter Pill Bar */}
        <div
          key={activeTab}
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-1.5 pt-1.5 @[600px]:pt-2 @[700px]:flex-nowrap"
        >
          {/* Left Parameter Pills */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 @[700px]:flex-nowrap @[700px]:gap-1.5 @[700px]:overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {/* 1. Model & Provider Popover Pill */}
            <Popover>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="选择生成模型"
                  className={pillBaseClass}
                >
                  <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="max-w-[104px] truncate font-mono text-[11.5px] @[640px]:max-w-[120px]">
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

            {/* 4. Multi-Source Reference / First-Last Frame Popover Pill */}
            {isImage ? (
              <>
                <Popover
                  open={refSourcePopoverOpen}
                  onOpenChange={(open) => {
                    if (open) {
                      setSourceClipboardHint(null);
                    }
                    setRefSourcePopoverOpen(open);
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-pressed={Boolean(sourceImageDataUrl) || refSourcePopoverOpen}
                      className={cn(
                        pillBaseClass,
                        sourceImageDataUrl && pillActiveClass,
                      )}
                    >
                      <ImagePlusIcon className="size-3.5" />
                      <span>参考图</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    data-testid="media-ref-source-popover"
                    align="start"
                    side="top"
                    sideOffset={8}
                    className="w-80 rounded-xl p-3"
                  >
                    {renderSourceChoiceContent('image')}
                  </PopoverContent>
                </Popover>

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
                <Popover
                  open={frameSourcePopoverOpen}
                  onOpenChange={(open) => {
                    if (open) {
                      setSourceClipboardHint(null);
                      setVideoPickerTarget(
                        !firstFrameDataUrl
                          ? 'first'
                          : !lastFrameDataUrl
                            ? 'last'
                            : 'first',
                      );
                    }
                    setFrameSourcePopoverOpen(open);
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-pressed={
                        Boolean(firstFrameDataUrl || lastFrameDataUrl) ||
                        frameSourcePopoverOpen
                      }
                      className={cn(
                        pillBaseClass,
                        (firstFrameDataUrl || lastFrameDataUrl) && pillActiveClass,
                      )}
                    >
                      <FrameIcon className="size-3.5" />
                      <span>首尾帧</span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    data-testid="media-ref-source-popover"
                    align="start"
                    side="top"
                    sideOffset={8}
                    className="w-80 rounded-xl p-3"
                  >
                    {renderSourceChoiceContent(videoPickerTarget)}
                  </PopoverContent>
                </Popover>

                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label="选择运镜指令"
                      className={cn(pillBaseClass, cameraMotion && pillActiveClass)}
                    >
                      <CameraIcon className="size-3.5 shrink-0" />
                      <span className="max-w-[84px] truncate @[780px]:max-w-[104px]">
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

            {/* 5. Dedicated Smart Clipboard Popover Pill */}
            <Popover
              open={clipboardPopoverOpen}
              onOpenChange={setClipboardPopoverOpen}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="从剪贴板读取"
                  title="从剪贴板读取图片或内容"
                  data-testid="media-clipboard-trigger"
                  className={pillBaseClass}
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
                  <span className="text-xs font-semibold text-foreground/90">
                    智能剪贴板
                  </span>
                  <button
                    type="button"
                    aria-label="重新读取剪贴板"
                    disabled={clipboardLoading}
                    onClick={() => void refreshClipboardSnapshot()}
                    className="claw-press inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCwIcon
                      className={cn('size-3', clipboardLoading && 'animate-spin')}
                    />
                    <span>重新读取</span>
                  </button>
                </div>

                {clipboardLoading ? (
                  <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-4 text-xs text-muted-foreground">
                    <Spinner className="size-3.5 text-primary" />
                    <span>正在读取剪贴板内容…</span>
                  </div>
                ) : clipboardSnapshot?.image ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2.5 rounded-xl border border-border/75 bg-muted/30 p-2">
                      <img
                        src={clipboardSnapshot.image.dataUrl}
                        alt="剪贴板图片预览"
                        className="size-12 shrink-0 rounded-lg border border-border/80 object-cover bg-background"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="truncate text-xs font-medium text-foreground">
                          {clipboardSnapshot.image.sourceName || '剪贴板图片'}
                        </p>
                        <p className="font-mono text-[10.5px] text-muted-foreground tabular-nums">
                          {[
                            clipboardSnapshot.image.width &&
                            clipboardSnapshot.image.height
                              ? `${clipboardSnapshot.image.width}×${clipboardSnapshot.image.height}`
                              : null,
                            formatByteSize(clipboardSnapshot.image.sizeBytes),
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
                          className="h-7 flex-1 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                          onClick={() => {
                            const img = clipboardSnapshot.image;
                            if (!img) return;
                            applyImageToSlot(
                              img.dataUrl,
                              'image',
                              sourceImageDataUrl
                                ? '已替换为剪贴板参考图'
                                : '已将剪贴板图片设为参考图',
                            );
                            setClipboardPopoverOpen(false);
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
                            const img = clipboardSnapshot.image;
                            if (!img) return;
                            onHandoffToVideoFrame(img.dataUrl);
                            setClipboardPopoverOpen(false);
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
                          className="h-7 rounded-lg bg-primary px-2 text-xs text-primary-foreground hover:bg-primary/90"
                          onClick={() => {
                            const img = clipboardSnapshot.image;
                            if (!img) return;
                            applyImageToSlot(
                              img.dataUrl,
                              'first',
                              firstFrameDataUrl
                                ? '已替换为剪贴板首帧'
                                : '已将剪贴板图片设为首帧',
                            );
                            setClipboardPopoverOpen(false);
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
                            const img = clipboardSnapshot.image;
                            if (!img) return;
                            applyImageToSlot(
                              img.dataUrl,
                              'last',
                              lastFrameDataUrl
                                ? '已替换为剪贴板尾帧'
                                : '已将剪贴板图片设为尾帧',
                            );
                            setClipboardPopoverOpen(false);
                          }}
                        >
                          设为尾帧{lastFrameDataUrl ? ' · 已有' : ''}
                        </Button>
                      </div>
                    )}
                  </div>
                ) : clipboardSnapshot?.isImageUrl && clipboardSnapshot.urls[0] ? (
                  <div className="space-y-2.5">
                    <div className="rounded-xl border border-border/75 bg-muted/30 px-2.5 py-2">
                      <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-primary">
                        <Link2Icon className="size-3" />
                        图片链接
                      </span>
                      <p className="mt-1 truncate font-mono text-[11px] text-foreground/85">
                        {clipboardSnapshot.urls[0]}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {isImage ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={fetchingImageUrl}
                          className="h-7 flex-1 gap-1 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                          onClick={() =>
                            void handleFetchImageUrlToSlot(
                              clipboardSnapshot.urls[0]!,
                              'image',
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
                            className="h-7 flex-1 gap-1 rounded-lg bg-primary px-2 text-xs text-primary-foreground hover:bg-primary/90"
                            onClick={() =>
                              void handleFetchImageUrlToSlot(
                                clipboardSnapshot.urls[0]!,
                                'first',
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
                            className="h-7 flex-1 rounded-lg px-2 text-xs"
                            onClick={() =>
                              void handleFetchImageUrlToSlot(
                                clipboardSnapshot.urls[0]!,
                                'last',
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
                        className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          handleAppendClipboardText(clipboardSnapshot.urls[0]!)
                        }
                      >
                        仅填入提示词
                      </Button>
                    </div>
                  </div>
                ) : clipboardSnapshot?.text &&
                  clipboardSnapshot.text.trim().length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="rounded-xl border border-border/75 bg-muted/30 px-2.5 py-2">
                      <p className="line-clamp-2 text-xs leading-relaxed text-foreground/90">
                        {clipboardSnapshot.text}
                      </p>
                      <p className="mt-1 font-mono text-[10px] text-muted-foreground tabular-nums">
                        {clipboardSnapshot.charCount} 字 · {clipboardSnapshot.lineCount} 行
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {prompt.trim().length > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 rounded-lg bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                          onClick={() =>
                            handleAppendClipboardText(clipboardSnapshot.text ?? '')
                          }
                        >
                          追加到提示词
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant={prompt.trim().length > 0 ? 'outline' : 'default'}
                        className="h-7 rounded-lg px-2.5 text-xs"
                        onClick={() =>
                          handleReplaceClipboardText(clipboardSnapshot.text ?? '')
                        }
                      >
                        替换提示词
                      </Button>
                      {isImage && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 rounded-lg px-2.5 text-xs"
                          onClick={() =>
                            handleFillClipboardNegative(clipboardSnapshot.text ?? '')
                          }
                        >
                          填入反向词
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2 rounded-xl border border-dashed border-border/80 bg-muted/20 p-3 text-center">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      剪贴板暂无图片或文本，复制截图、图片或提示词后再试
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 rounded-lg px-2.5 text-xs"
                      onClick={() => void refreshClipboardSnapshot()}
                    >
                      <RefreshCwIcon className="size-3" />
                      <span>重新读取</span>
                    </Button>
                  </div>
                )}
              </PopoverContent>
            </Popover>
          </div>

          {/* Right Actions: Split AI Polish (with Style Picker) + Primary Emerald Generate CTA */}
          <div className="ml-auto flex shrink-0 items-center gap-1 @[600px]:gap-1.5">
            <div className="inline-flex items-center rounded-full border border-border/70 bg-muted/35 p-0.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={polishing || submitting}
                aria-label="AI 润色"
                onClick={() => void onPolish(polishStyle)}
                className="h-6 gap-1 rounded-l-full rounded-r-sm px-2 text-xs whitespace-nowrap text-muted-foreground hover:bg-primary/10 hover:text-primary @[600px]:h-7 @[600px]:px-2"
              >
                {polishing ? (
                  <Spinner className="size-3.5 shrink-0 text-primary" />
                ) : (
                  <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                )}
                <span>{polishing ? '润色中…' : 'AI 润色'}</span>
                {polishStyle !== 'auto' && !polishing && (
                  <span className="hidden text-[10.5px] text-primary/80 @[600px]:inline">
                    · {getPolishStyleLabel(polishStyle)}
                  </span>
                )}
              </Button>

              <Popover open={polishMenuOpen} onOpenChange={setPolishMenuOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label="选择润色风格"
                    disabled={polishing || submitting}
                    className="claw-press inline-flex h-6 w-5 items-center justify-center rounded-r-full text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary cursor-pointer disabled:opacity-50 @[600px]:h-7 @[600px]:w-6"
                  >
                    <ChevronDownIcon className="size-3" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  side="top"
                  sideOffset={8}
                  className="w-56 space-y-1 rounded-xl p-1.5"
                >
                  <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
                    润色风格（预览后决定是否采用）
                  </div>
                  {POLISH_STYLE_OPTIONS.map((opt) => {
                    const active = polishStyle === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          onChangePolishStyle(opt.value);
                          setPolishMenuOpen(false);
                          void onPolish(opt.value);
                        }}
                        className={cn(
                          'claw-press flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors cursor-pointer',
                          active
                            ? 'bg-primary/10 text-primary'
                            : 'text-foreground hover:bg-muted/70',
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block text-xs font-medium">
                            {opt.label}
                          </span>
                          <span className="block text-[10.5px] text-muted-foreground">
                            {opt.description}
                          </span>
                        </span>
                        {active && <CheckIcon className="mt-0.5 size-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </PopoverContent>
              </Popover>
            </div>

            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setPasteChoice(null);
                setUndoClearPrompt(null);
                void onSubmit();
              }}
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
