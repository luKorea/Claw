import type { RefObject } from 'react';

import type { ClipboardImagePayload } from '@/lib/clipboard';
import type { MediaPolishStyle } from '@/lib/media';
import type { CustomProvider } from '@/stores/customProviders';
import type { MediaKind } from '@/types/media';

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

/** 参考图或视频首尾帧写入槽位。 */
export type MediaImageSlot = 'image' | 'first' | 'last';

/** 视频多来源选择器当前目标帧槽位。 */
export type VideoFrameTarget = 'first' | 'last';

/** AI 润色风格选项定义。 */
export interface PolishStyleOption {
  value: MediaPolishStyle;
  label: string;
  description: string;
}

/** 非破坏性智能粘贴选择条状态。 */
export type PasteChoiceState =
  | { kind: 'image-loaded-undo'; image: ClipboardImagePayload }
  | { kind: 'image-conflict'; image: ClipboardImagePayload }
  | { kind: 'video-image-choice'; image: ClipboardImagePayload }
  | { kind: 'image-url'; url: string; previousPrompt: string }
  | { kind: 'long-text'; pastedText: string; previousPrompt: string };

/** 胶囊式媒体创作器外部属性契约。 */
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
