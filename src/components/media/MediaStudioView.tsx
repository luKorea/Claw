import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClapperboardIcon, FilmIcon, ImageIcon } from 'lucide-react';

import type { MediaGeneration, MediaKind } from '@/types/media';
import { enrichMediaPromptWithLlm, type MediaPolishStyle } from '@/lib/media';
import { cn } from '@/lib/utils';
import { extractLastFrameFromVideoUrl } from '@/lib/video-frame';
import {
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import { useMediaStore } from '@/stores/media';
import {
  useProviderKeysStore,
  type ProviderKeyStateMap,
} from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { buildVideoContinuationPrompt } from '@/stores/storyboards';
import { useWorkstationStore } from '@/stores/workstation';
import { isStaticProviderId, makeCustomModelId } from '@/types/providers';

import { MediaArtboardStage } from './MediaArtboardStage';
import {
  MediaCapsuleComposer,
  type GalleryImageOption,
  type MediaPolishSuggestion,
} from './MediaCapsuleComposer';
import { MediaHistoryRail } from './MediaHistoryRail';
import { MediaLightbox } from './MediaLightbox';
import { StoryboardDirectorView } from './StoryboardDirectorView';
import {
  copyTextSafe,
  enrichImagePrompt,
  enrichVideoPrompt,
  extractCameraMotionFromPrompt,
  getVisibleCustomProviderModels,
  inferBuiltinProviderForModel,
  prioritizeActiveMediaItems,
  toggleCameraMotionInPrompt,
  VIDEO_POLL_TIMEOUT_MS,
  type MediaStatusFilter,
} from './media-studio-helpers';

function matchesFilter(item: MediaGeneration, filter: MediaStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'succeeded') return item.status === 'succeeded';
  return item.status === 'queued' || item.status === 'running';
}

/**
 * 为默认生图/生视频模型解析初始服务商与模型：
 * 1. 若默认模型已存在于启用且未停用的自定义服务商可见模型列表中，优先归属该服务商；
 * 2. 否则推断内置服务商，若该内置服务商未配置 API Key 或已被停用，自动切换至首个拥有对应模态可见模型的自定义服务商及其首个匹配模型；
 * 3. 否则回退至内置服务商与默认模型。
 */
function resolveInitialMediaTarget(
  kind: MediaKind,
  defaultModelId: string,
  enabledCustomProviders: readonly CustomProvider[],
  keys: ProviderKeyStateMap,
  disabledProviders: readonly string[],
  providerCustomModels: Readonly<Record<string, readonly string[]>>,
  providerHiddenModels: Readonly<Record<string, readonly string[]>>,
): { provider: string; model: string } {
  const fallbackModel = kind === 'image' ? 'gpt-image-1' : 'MiniMax-Hailuo-02';
  const trimmed = defaultModelId.trim() || fallbackModel;

  const matchedCustom = enabledCustomProviders.find((provider) =>
    getVisibleCustomProviderModels(
      provider,
      providerCustomModels,
      providerHiddenModels,
    ).includes(trimmed),
  );
  if (matchedCustom) {
    return { provider: matchedCustom.id, model: trimmed };
  }

  const builtin = inferBuiltinProviderForModel(trimmed);
  const builtinReady =
    isStaticProviderId(builtin) &&
    Boolean(keys[builtin]?.configured) &&
    !disabledProviders.includes(builtin);

  if (!builtinReady) {
    for (const custom of enabledCustomProviders) {
      const matchingModels = getVisibleCustomProviderModels(
        custom,
        providerCustomModels,
        providerHiddenModels,
        kind,
      );
      if (matchingModels.length > 0) {
        return { provider: custom.id, model: matchingModels[0]! };
      }
    }
  }

  return { provider: builtin, model: trimmed };
}

/**
 * Claw 2.0 视觉与媒体创作工作台（现代双栏桌面架构，对齐 Chat Workstation & Cherry Studio Paintings）：
 * - 左侧（248px 可收起侧栏）：生图/生视频分段切换、`+ 新建创作`、三态筛选与 48×48 微缩图横向历史列表
 * - 右侧（flex-1 纯净画布）：52px 静谧顶栏 + 100% 原比例无裁剪展台 + 底部居中 max-w-3xl 智能剪贴板胶囊创作器
 */
export function MediaStudioView() {
  const items = useMediaStore((s) => s.items);
  const activeTab = useMediaStore((s) => s.activeTab);
  const selectedItemId = useMediaStore((s) => s.selectedItemId);
  const handoffFirstFrame = useMediaStore((s) => s.handoffFirstFrame);
  const handoffImageReference = useMediaStore((s) => s.handoffImageReference);
  const storeError = useMediaStore((s) => s.error);
  const setActiveTab = useMediaStore((s) => s.setActiveTab);
  const setSelectedItemId = useMediaStore((s) => s.setSelectedItemId);
  const clearHandoff = useMediaStore((s) => s.clearHandoff);
  const clearImageHandoff = useMediaStore((s) => s.clearImageHandoff);
  const handoffImageToVideo = useMediaStore((s) => s.handoffImageToVideo);
  const createImage = useMediaStore((s) => s.createImage);
  const createVideo = useMediaStore((s) => s.createVideo);
  const pollVideo = useMediaStore((s) => s.pollVideo);
  const removeItem = useMediaStore((s) => s.removeItem);
  const saveToDisk = useMediaStore((s) => s.saveToDisk);

  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const providerCustomModels = useSettingsStore((s) => s.providerCustomModels);
  const providerHiddenModels = useSettingsStore((s) => s.providerHiddenModels);
  const keys = useProviderKeysStore((s) => s.keys);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const customProvidersHydrated = useCustomProvidersStore((s) => s.hydrated);
  const openSettings = useWorkstationStore((s) => s.openSettings);

  const enabledCustomProviders = useMemo(
    () =>
      customProviders.filter(
        (p) => p.enabled && !disabledProviders.includes(p.id),
      ),
    [customProviders, disabledProviders],
  );

  // Image draft state
  const [imageProvider, setImageProvider] = useState<string>(
    () =>
      resolveInitialMediaTarget(
        'image',
        defaultImageModel,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      ).provider,
  );
  const [imageProviderTouched, setImageProviderTouched] = useState(false);
  const [imageModel, setImageModel] = useState<string>(
    () =>
      resolveInitialMediaTarget(
        'image',
        defaultImageModel,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      ).model,
  );
  const [imageModelTouched, setImageModelTouched] = useState(false);
  const [imagePrompt, setImagePrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [sourceImageDataUrl, setSourceImageDataUrl] = useState<string | null>(null);
  const [strength, setStrength] = useState<number>(0.65);
  const [imageAspectRatio, setImageAspectRatio] = useState<string>('16:9');
  const [imageResolution, setImageResolution] = useState<string>('2K');
  const [imageCount, setImageCount] = useState<number>(1);

  // Video draft state
  const [videoProvider, setVideoProvider] = useState<string>(
    () =>
      resolveInitialMediaTarget(
        'video',
        defaultVideoModel,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      ).provider,
  );
  const [videoProviderTouched, setVideoProviderTouched] = useState(false);
  const [videoModel, setVideoModel] = useState<string>(
    () =>
      resolveInitialMediaTarget(
        'video',
        defaultVideoModel,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      ).model,
  );
  const [videoModelTouched, setVideoModelTouched] = useState(false);
  const [videoPrompt, setVideoPrompt] = useState('');
  const [cameraMotion, setCameraMotion] = useState<string | null>(null);
  const [firstFrameDataUrl, setFirstFrameDataUrl] = useState<string | null>(null);
  const [firstFrameFromImageStudio, setFirstFrameFromImageStudio] = useState(false);
  const [lastFrameDataUrl, setLastFrameDataUrl] = useState<string | null>(null);
  const [videoAspectRatio, setVideoAspectRatio] = useState<string>('16:9');
  const [videoDurationSecs, setVideoDurationSecs] = useState<number>(5);
  const [videoResolution, setVideoResolution] = useState<string>('1080p');

  // Non-destructive AI Polish state
  const [polishStyle, setPolishStyle] = useState<MediaPolishStyle>('auto');
  const [polishSuggestion, setPolishSuggestion] =
    useState<MediaPolishSuggestion | null>(null);
  const [undoPolishState, setUndoPolishState] = useState<{
    kind: MediaKind;
    prompt: string;
  } | null>(null);

  // Layout & shared UI state
  const [studioMode, setStudioMode] = useState<'media' | 'director'>('media');
  const [continuingVideo, setContinuingVideo] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [railMounted, setRailMounted] = useState(true);
  const [railEntered, setRailEntered] = useState(true);
  const [isDraftBlank, setIsDraftBlank] = useState(false);
  const [statusFilter, setStatusFilter] = useState<MediaStatusFilter>('all');
  const [submittingKind, setSubmittingKind] = useState<MediaKind | null>(null);
  const [polishingKind, setPolishingKind] = useState<MediaKind | null>(null);
  const [pausedPollingIds, setPausedPollingIds] = useState<string[]>([]);
  const [timedOutPollingIds, setTimedOutPollingIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [lightboxItemId, setLightboxItemId] = useState<string | null>(null);

  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const pollingInFlightRef = useRef<Set<string>>(new Set());
  const pollStartedAtRef = useRef<Map<string, number>>(new Map());

  const focusPromptTextarea = useCallback(() => {
    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current);
    }
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active.closest('[data-slot="popover-content"], [role="dialog"]')
      ) {
        return;
      }
      promptTextareaRef.current?.focus();
    });
  }, []);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (focusRafRef.current !== null) {
        window.cancelAnimationFrame(focusRafRef.current);
      }
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // 248px 历史侧栏丝滑收起/展开与 200ms 延迟卸载控制
  useEffect(() => {
    if (sidebarCollapsed) {
      setRailEntered(false);
      const timer = window.setTimeout(() => {
        setRailMounted(false);
      }, 200);
      return () => window.clearTimeout(timer);
    }

    setRailMounted(true);
    const frameId = window.requestAnimationFrame(() => {
      setRailEntered(true);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [sidebarCollapsed]);

  // 挂载时水合媒体作品、自定义服务商与内置密钥状态
  useEffect(() => {
    void useMediaStore.getState().hydrate();
    if (!useCustomProvidersStore.getState().hydrated) {
      void useCustomProvidersStore.getState().hydrate().catch(() => {});
    }
    if (!useProviderKeysStore.getState().initialized) {
      void useProviderKeysStore.getState().refreshAll().catch(() => {});
    }
  }, []);

  // 自动跟随默认生图模型、内置密钥/停用状态与自定义中转站归属
  useEffect(() => {
    if (imageProviderTouched || imageModelTouched) return;
    const resolved = resolveInitialMediaTarget(
      'image',
      defaultImageModel,
      enabledCustomProviders,
      keys,
      disabledProviders,
      providerCustomModels,
      providerHiddenModels,
    );
    setImageProvider(resolved.provider);
    setImageModel(resolved.model);
  }, [
    defaultImageModel,
    disabledProviders,
    enabledCustomProviders,
    imageModelTouched,
    imageProviderTouched,
    keys,
    providerCustomModels,
    providerHiddenModels,
    setDefaultImageModel,
  ]);

  // 删除或停用当前选中的自定义服务商（或隐藏当前选中模型）时自动回退可用渠道，不被 touched 标记卡死
  useEffect(() => {
    if (!customProvidersHydrated && imageProvider.startsWith('custom:')) return;
    const customInvalid =
      imageProvider.startsWith('custom:') &&
      !enabledCustomProviders.some((p) => p.id === imageProvider);
    const providerDisabled = disabledProviders.includes(imageProvider);
    if (customInvalid || providerDisabled) {
      const candidateDefault =
        defaultImageModel.trim() === imageModel.trim() ? '' : defaultImageModel;
      const fallback = resolveInitialMediaTarget(
        'image',
        candidateDefault,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      );
      setImageProviderTouched(false);
      setImageModelTouched(false);
      setImageProvider(fallback.provider);
      setImageModel(fallback.model);
      if (defaultImageModel.trim() === imageModel.trim()) {
        setDefaultImageModel(fallback.model);
      }
      return;
    }

    if (imageProvider.startsWith('custom:')) {
      const custom = enabledCustomProviders.find((p) => p.id === imageProvider);
      if (custom) {
        const hidden = new Set(providerHiddenModels[custom.id] ?? []);
        const isCurrentHidden =
          hidden.has(imageModel) ||
          hidden.has(makeCustomModelId(custom.id, imageModel));
        if (isCurrentHidden) {
          const visible = getVisibleCustomProviderModels(
            custom,
            providerCustomModels,
            providerHiddenModels,
            'image',
          );
          if (visible.length > 0) {
            setImageModel(visible[0]!);
          }
        }
      }
    }
  }, [
    customProvidersHydrated,
    defaultImageModel,
    disabledProviders,
    enabledCustomProviders,
    imageModel,
    imageProvider,
    keys,
    providerCustomModels,
    providerHiddenModels,
    setDefaultImageModel,
  ]);

  // 自动跟随默认生视频模型、内置密钥/停用状态与自定义中转站归属
  useEffect(() => {
    if (videoProviderTouched || videoModelTouched) return;
    const resolved = resolveInitialMediaTarget(
      'video',
      defaultVideoModel,
      enabledCustomProviders,
      keys,
      disabledProviders,
      providerCustomModels,
      providerHiddenModels,
    );
    setVideoProvider(resolved.provider);
    setVideoModel(resolved.model);
  }, [
    defaultVideoModel,
    disabledProviders,
    enabledCustomProviders,
    keys,
    providerCustomModels,
    providerHiddenModels,
    videoModelTouched,
    videoProviderTouched,
  ]);

  // 删除或停用当前选中的自定义视频服务商（或隐藏当前视频模型）时自动回退可用渠道
  useEffect(() => {
    if (!customProvidersHydrated && videoProvider.startsWith('custom:')) return;
    const customInvalid =
      videoProvider.startsWith('custom:') &&
      !enabledCustomProviders.some((p) => p.id === videoProvider);
    const providerDisabled = disabledProviders.includes(videoProvider);
    if (customInvalid || providerDisabled) {
      const candidateDefault =
        defaultVideoModel.trim() === videoModel.trim() ? '' : defaultVideoModel;
      const fallback = resolveInitialMediaTarget(
        'video',
        candidateDefault,
        enabledCustomProviders,
        keys,
        disabledProviders,
        providerCustomModels,
        providerHiddenModels,
      );
      setVideoProviderTouched(false);
      setVideoModelTouched(false);
      setVideoProvider(fallback.provider);
      setVideoModel(fallback.model);
      if (defaultVideoModel.trim() === videoModel.trim()) {
        setDefaultVideoModel(fallback.model);
      }
      return;
    }

    if (videoProvider.startsWith('custom:')) {
      const custom = enabledCustomProviders.find((p) => p.id === videoProvider);
      if (custom) {
        const hidden = new Set(providerHiddenModels[custom.id] ?? []);
        const isCurrentHidden =
          hidden.has(videoModel) ||
          hidden.has(makeCustomModelId(custom.id, videoModel));
        if (isCurrentHidden) {
          const visible = getVisibleCustomProviderModels(
            custom,
            providerCustomModels,
            providerHiddenModels,
            'video',
          );
          if (visible.length > 0) {
            setVideoModel(visible[0]!);
          }
        }
      }
    }
  }, [
    customProvidersHydrated,
    defaultVideoModel,
    disabledProviders,
    enabledCustomProviders,
    keys,
    providerCustomModels,
    providerHiddenModels,
    setDefaultVideoModel,
    videoModel,
    videoProvider,
  ]);

  // 接收「以此图生视频」首帧数据
  useEffect(() => {
    if (!handoffFirstFrame?.url) return;
    setStudioMode('media');
    setFirstFrameDataUrl(handoffFirstFrame.url);
    setFirstFrameFromImageStudio(true);
    if (handoffFirstFrame.prompt) {
      setVideoPrompt(handoffFirstFrame.prompt);
    }
    setIsDraftBlank(true);
    setSelectedItemId(null);
    setFormError(null);
    clearHandoff();
    focusPromptTextarea();
  }, [handoffFirstFrame, clearHandoff, focusPromptTextarea, setSelectedItemId]);

  // 接收来自对话等入口的「转去 AI 图生图」参考图数据
  useEffect(() => {
    if (!handoffImageReference?.url) return;
    setStudioMode('media');
    setActiveTab('image');
    setSourceImageDataUrl(handoffImageReference.url);
    if (handoffImageReference.prompt) {
      setImagePrompt(handoffImageReference.prompt);
    }
    setIsDraftBlank(true);
    setSelectedItemId(null);
    setFormError(null);
    clearImageHandoff();
    showNotice('已载入参考图，进入 AI 图生图工作台');
    focusPromptTextarea();
  }, [
    handoffImageReference,
    clearImageHandoff,
    focusPromptTextarea,
    setActiveTab,
    setSelectedItemId,
    showNotice,
  ]);

  // 监听排队/渲染中的视频任务，每 2 秒自动轮询（支持手动暂停与超时自动暂停提醒）
  const activeVideoIdsKey = useMemo(
    () =>
      items
        .filter(
          (item) =>
            item.kind === 'video' &&
            (item.status === 'queued' || item.status === 'running'),
        )
        .map((item) => item.id)
        .join(','),
    [items],
  );

  // 清理已结束或删除任务的轮询计时与暂停状态
  useEffect(() => {
    const activeSet = new Set(activeVideoIdsKey.split(',').filter(Boolean));
    for (const id of Array.from(pollStartedAtRef.current.keys())) {
      if (!activeSet.has(id)) {
        pollStartedAtRef.current.delete(id);
      }
    }
    for (const id of activeSet) {
      if (!pollStartedAtRef.current.has(id)) {
        pollStartedAtRef.current.set(id, Date.now());
      }
    }
    setPausedPollingIds((prev) => {
      const next = prev.filter((id) => activeSet.has(id));
      return next.length === prev.length ? prev : next;
    });
    setTimedOutPollingIds((prev) => {
      const next = prev.filter((id) => activeSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeVideoIdsKey]);

  const pausedPollingKey = pausedPollingIds.join(',');
  const timedOutPollingKey = timedOutPollingIds.join(',');

  useEffect(() => {
    if (!activeVideoIdsKey) return;
    const pausedSet = new Set(pausedPollingKey.split(',').filter(Boolean));
    const timedOutSet = new Set(timedOutPollingKey.split(',').filter(Boolean));
    const ids = activeVideoIdsKey
      .split(',')
      .filter((id) => Boolean(id) && !pausedSet.has(id) && !timedOutSet.has(id));
    if (ids.length === 0) return;

    const timer = window.setInterval(() => {
      const store = useMediaStore.getState();
      const nowMs = Date.now();
      for (const id of ids) {
        const startedAt = pollStartedAtRef.current.get(id) ?? nowMs;
        if (nowMs - startedAt >= VIDEO_POLL_TIMEOUT_MS) {
          setTimedOutPollingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
          showNotice('视频渲染轮询已超过 10 分钟并暂停，可点击「恢复轮询」或「刷新进度」继续查询');
          continue;
        }
        if (pollingInFlightRef.current.has(id)) continue;
        pollingInFlightRef.current.add(id);
        void store
          .pollVideo(id)
          .catch(() => {})
          .finally(() => {
            pollingInFlightRef.current.delete(id);
          });
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeVideoIdsKey, pausedPollingKey, showNotice, timedOutPollingKey]);

  const imageItems = useMemo(
    () => items.filter((item) => item.kind === 'image'),
    [items],
  );
  const videoItems = useMemo(
    () => items.filter((item) => item.kind === 'video'),
    [items],
  );

  const recentGalleryImages = useMemo<GalleryImageOption[]>(() => {
    const result: GalleryImageOption[] = [];
    for (const item of imageItems) {
      if (item.status !== 'succeeded') continue;
      const url = item.outputUrls[0] ?? item.thumbnailUrl;
      if (!url) continue;
      result.push({
        id: item.id,
        url,
        prompt: item.prompt,
        model: item.model,
        aspectRatio: item.aspectRatio,
      });
      if (result.length >= 12) break;
    }
    return result;
  }, [imageItems]);

  const filteredImages = useMemo(
    () => imageItems.filter((item) => matchesFilter(item, statusFilter)),
    [imageItems, statusFilter],
  );
  const filteredVideos = useMemo(
    () => videoItems.filter((item) => matchesFilter(item, statusFilter)),
    [videoItems, statusFilter],
  );

  const activeItems = activeTab === 'image' ? filteredImages : filteredVideos;
  const prioritizedActive = useMemo(
    () => prioritizeActiveMediaItems(activeItems),
    [activeItems],
  );

  const displayedItem = useMemo(() => {
    if (isDraftBlank) return null;
    if (selectedItemId) {
      const exact = activeItems.find((item) => item.id === selectedItemId);
      if (exact) return exact;
    }
    return prioritizedActive[0] ?? null;
  }, [activeItems, isDraftBlank, prioritizedActive, selectedItemId]);

  const activeVideoCount = useMemo(
    () =>
      videoItems.filter(
        (item) => item.status === 'queued' || item.status === 'running',
      ).length,
    [videoItems],
  );

  const lightboxItem = useMemo(
    () => (lightboxItemId ? (items.find((i) => i.id === lightboxItemId) ?? null) : null),
    [items, lightboxItemId],
  );

  const lightboxGalleryItems = useMemo(() => {
    if (!lightboxItem) return [];
    if (prioritizedActive.some((entry) => entry.id === lightboxItem.id)) {
      return prioritizedActive;
    }
    const sameKind = lightboxItem.kind === 'image' ? imageItems : videoItems;
    return prioritizeActiveMediaItems(sameKind);
  }, [imageItems, lightboxItem, prioritizedActive, videoItems]);

  const lightboxGalleryIndex = useMemo(
    () =>
      lightboxItem
        ? lightboxGalleryItems.findIndex((entry) => entry.id === lightboxItem.id)
        : -1,
    [lightboxGalleryItems, lightboxItem],
  );

  const hasLightboxPrevItem = lightboxGalleryIndex > 0;
  const hasLightboxNextItem =
    lightboxGalleryIndex >= 0 &&
    lightboxGalleryIndex < lightboxGalleryItems.length - 1;

  const handleLightboxPrevItem = useCallback(() => {
    if (lightboxGalleryIndex <= 0) return;
    const prevItem = lightboxGalleryItems[lightboxGalleryIndex - 1];
    if (!prevItem) return;
    setLightboxItemId(prevItem.id);
    setSelectedItemId(prevItem.id);
  }, [lightboxGalleryIndex, lightboxGalleryItems, setSelectedItemId]);

  const handleLightboxNextItem = useCallback(() => {
    if (
      lightboxGalleryIndex < 0 ||
      lightboxGalleryIndex >= lightboxGalleryItems.length - 1
    ) {
      return;
    }
    const nextItem = lightboxGalleryItems[lightboxGalleryIndex + 1];
    if (!nextItem) return;
    setLightboxItemId(nextItem.id);
    setSelectedItemId(nextItem.id);
  }, [lightboxGalleryIndex, lightboxGalleryItems, setSelectedItemId]);

  const handleChangeTab = useCallback(
    (nextTab: MediaKind) => {
      setActiveTab(nextTab);
      setIsDraftBlank(false);
      setFormError(null);
    },
    [setActiveTab],
  );

  const handleNewDraft = useCallback(() => {
    setIsDraftBlank(true);
    setSelectedItemId(null);
    setFormError(null);
    setUndoPolishState(null);
    promptTextareaRef.current?.focus();
    focusPromptTextarea();
  }, [focusPromptTextarea, setSelectedItemId]);

  const handleSelectHistoryItem = useCallback(
    (id: string) => {
      setIsDraftBlank(false);
      setSelectedItemId(id);
    },
    [setSelectedItemId],
  );

  const handleSubmit = useCallback(async () => {
    setPolishSuggestion(null);
    setUndoPolishState(null);
    if (activeTab === 'image') {
      const trimmedPrompt = imagePrompt.trim();
      if (!trimmedPrompt) {
        setFormError('请先输入画面描述，或点击「AI 润色」生成灵感提示词');
        return;
      }
      if (!imageModel.trim()) {
        setFormError('请指定生图模型 ID');
        return;
      }
      const mode: 't2i' | 'i2i' = sourceImageDataUrl ? 'i2i' : 't2i';
      setFormError(null);
      setDismissedError(null);
      setIsDraftBlank(false);
      setSubmittingKind('image');
      try {
        const created = await createImage({
          provider: imageProvider,
          model: imageModel.trim(),
          mode,
          prompt: trimmedPrompt,
          negativePrompt: negativePrompt.trim() || undefined,
          aspectRatio: imageAspectRatio,
          resolution: imageResolution,
          count: imageCount,
          sourceImageDataUrl:
            mode === 'i2i' ? (sourceImageDataUrl ?? undefined) : undefined,
          strength: mode === 'i2i' ? strength : undefined,
        });
        if (created.status === 'failed') {
          setNotice(null);
          return;
        }
        showNotice(`已生成 ${created.outputUrls.length || imageCount} 张图像作品`);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmittingKind((prev) => (prev === 'image' ? null : prev));
      }
      return;
    }

    const trimmedPrompt = videoPrompt.trim();
    if (!trimmedPrompt) {
      setFormError('请先输入分镜描述，或点击「AI 润色」生成示例镜头');
      return;
    }
    if (!videoModel.trim()) {
      setFormError('请指定视频生成模型 ID');
      return;
    }
    if (lastFrameDataUrl && !firstFrameDataUrl) {
      setFormError('使用尾帧过渡时请同时上传首帧参考图');
      return;
    }
    const mode: 't2v' | 'i2v' = firstFrameDataUrl ? 'i2v' : 't2v';
    setFormError(null);
    setDismissedError(null);
    setIsDraftBlank(false);
    setSubmittingKind('video');
    try {
      const created = await createVideo({
        provider: videoProvider,
        model: videoModel.trim(),
        mode,
        prompt: trimmedPrompt,
        aspectRatio: videoAspectRatio,
        resolution: videoResolution,
        durationSecs: videoDurationSecs,
        cameraMotion: cameraMotion ?? undefined,
        firstFrameDataUrl:
          mode === 'i2v' ? (firstFrameDataUrl ?? undefined) : undefined,
        lastFrameDataUrl:
          mode === 'i2v' ? (lastFrameDataUrl ?? undefined) : undefined,
      });
      if (created.status === 'failed') {
        setNotice(null);
        return;
      }
      if (created.status === 'succeeded') {
        showNotice('视频已渲染完成，可在主画布直接播放');
        return;
      }
      showNotice('已提交视频渲染任务，正在自动追踪进度');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingKind((prev) => (prev === 'video' ? null : prev));
    }
  }, [
    activeTab,
    cameraMotion,
    createImage,
    createVideo,
    firstFrameDataUrl,
    imageAspectRatio,
    imageCount,
    imageModel,
    imagePrompt,
    imageProvider,
    imageResolution,
    lastFrameDataUrl,
    negativePrompt,
    showNotice,
    sourceImageDataUrl,
    strength,
    videoAspectRatio,
    videoDurationSecs,
    videoModel,
    videoPrompt,
    videoProvider,
    videoResolution,
  ]);

  const handleReuseParams = useCallback(
    (item: MediaGeneration) => {
      setActiveTab(item.kind);
      if (item.kind === 'image') {
        setImageProvider(item.provider);
        setImageProviderTouched(true);
        setImageModel(item.model);
        setImageModelTouched(true);
        setImagePrompt(item.prompt);
        setNegativePrompt(item.negativePrompt ?? '');
        setImageAspectRatio(item.aspectRatio || '16:9');
        setImageResolution(item.resolution || '2K');
        setSourceImageDataUrl(
          item.mode === 'i2i' && item.sourceImageUrl ? item.sourceImageUrl : null,
        );
      } else {
        setVideoProvider(item.provider);
        setVideoProviderTouched(true);
        setVideoModel(item.model);
        setVideoModelTouched(true);
        setVideoPrompt(item.prompt);
        setCameraMotion(extractCameraMotionFromPrompt(item.prompt));
        setVideoAspectRatio(item.aspectRatio || '16:9');
        setVideoResolution(item.resolution || '1080p');
        setVideoDurationSecs(item.durationSecs ?? 5);
        setFirstFrameDataUrl(
          item.mode === 'i2v' && item.sourceImageUrl ? item.sourceImageUrl : null,
        );
        setFirstFrameFromImageStudio(false);
        setLastFrameDataUrl(null);
      }
      setFormError(null);
      showNotice('已回填同款参数至胶囊创作栏');
      focusPromptTextarea();
    },
    [focusPromptTextarea, setActiveTab, showNotice],
  );

  const handleFillPromptToComposer = useCallback(
    (promptText: string) => {
      if (activeTab === 'image') {
        setImagePrompt(promptText);
      } else {
        setVideoPrompt(promptText);
      }
      setFormError(null);
      showNotice('已将提示词填入编辑框');
      focusPromptTextarea();
    },
    [activeTab, focusPromptTextarea, showNotice],
  );

  const handleHandoffToVideo = useCallback(
    (url: string, promptText: string) => {
      handoffImageToVideo(url, promptText);
      showNotice('已载入首帧参考图，进入 AI 视频工作台');
    },
    [handoffImageToVideo, showNotice],
  );

  const handleHandoffToVideoFrame = useCallback(
    (dataUrl: string) => {
      handoffImageToVideo(dataUrl, imagePrompt.trim() || undefined);
      showNotice('已载入首帧参考图，进入 AI 视频工作台');
    },
    [handoffImageToVideo, imagePrompt, showNotice],
  );

  const handleSwapVideoFrames = useCallback(() => {
    setFirstFrameDataUrl(lastFrameDataUrl);
    setLastFrameDataUrl(firstFrameDataUrl);
    setFirstFrameFromImageStudio(false);
    showNotice('已互换首帧与尾帧参考图');
  }, [firstFrameDataUrl, lastFrameDataUrl, showNotice]);

  const handleUseAsReference = useCallback(
    (url: string) => {
      setActiveTab('image');
      setSourceImageDataUrl(url);
      setFormError(null);
      showNotice('已设为图生图参考图');
      focusPromptTextarea();
    },
    [focusPromptTextarea, setActiveTab, showNotice],
  );

  const handleDownload = useCallback(
    async (url: string, suggestedName: string) => {
      try {
        const savedPath = await saveToDisk(url, suggestedName);
        showNotice(
          savedPath ? `已保存：${savedPath}` : `已触发下载：${suggestedName}`,
        );
      } catch (err) {
        showNotice(
          err instanceof Error ? `保存失败：${err.message}` : '保存失败',
        );
      }
    },
    [saveToDisk, showNotice],
  );

  const handleCopyPrompt = useCallback(
    async (text: string) => {
      await copyTextSafe(text);
      showNotice('已复制提示词到剪贴板');
    },
    [showNotice],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      await removeItem(id);
      setLightboxItemId((cur) => (cur === id ? null : cur));
      showNotice('已删除该条媒体记录');
    },
    [removeItem, showNotice],
  );

  const handleInspect = useCallback(
    (id: string) => {
      setIsDraftBlank(false);
      setSelectedItemId(id);
      setLightboxItemId(id);
    },
    [setSelectedItemId],
  );

  const handleRetryFailedItem = useCallback(
    async (item: MediaGeneration) => {
      if (submittingKind !== null) return;
      const customRemoved =
        item.provider.startsWith('custom:') &&
        !enabledCustomProviders.some((p) => p.id === item.provider);
      const effectiveProvider = customRemoved
        ? item.kind === 'image'
          ? imageProvider
          : videoProvider
        : item.provider;

      setActiveTab(item.kind);
      setFormError(null);
      setDismissedError(null);
      setIsDraftBlank(false);
      setSubmittingKind(item.kind);
      try {
        if (item.kind === 'image') {
          const created = await createImage({
            provider: effectiveProvider,
            model: item.model,
            mode: item.mode === 'i2i' && item.sourceImageUrl ? 'i2i' : 't2i',
            prompt: item.prompt,
            negativePrompt: item.negativePrompt || undefined,
            aspectRatio: item.aspectRatio || '16:9',
            resolution: item.resolution || '2K',
            count: Math.max(1, item.outputUrls.length || 1),
            sourceImageDataUrl:
              item.mode === 'i2i' && item.sourceImageUrl
                ? item.sourceImageUrl
                : undefined,
            strength: item.mode === 'i2i' ? strength : undefined,
          });
          if (created.status === 'failed') {
            setNotice(null);
            return;
          }
          showNotice(`重试成功，已生成 ${created.outputUrls.length || 1} 张图像作品`);
        } else {
          const created = await createVideo({
            provider: effectiveProvider,
            model: item.model,
            mode: item.mode === 'i2v' && item.sourceImageUrl ? 'i2v' : 't2v',
            prompt: item.prompt,
            aspectRatio: item.aspectRatio || '16:9',
            resolution: item.resolution || '1080p',
            durationSecs: item.durationSecs ?? 5,
            cameraMotion: extractCameraMotionFromPrompt(item.prompt) ?? undefined,
            firstFrameDataUrl:
              item.mode === 'i2v' && item.sourceImageUrl
                ? item.sourceImageUrl
                : undefined,
          });
          if (created.status === 'failed') {
            setNotice(null);
            return;
          }
          if (created.status === 'succeeded') {
            showNotice('重试成功，视频已渲染完成');
            return;
          }
          showNotice('已重新提交视频渲染任务，正在自动追踪进度');
        }
      } catch (err) {
        setFormError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmittingKind((prev) => (prev === item.kind ? null : prev));
      }
    },
    [
      createImage,
      createVideo,
      enabledCustomProviders,
      imageProvider,
      setActiveTab,
      showNotice,
      strength,
      submittingKind,
      videoProvider,
    ],
  );

  const handleCancelVideoPolling = useCallback(
    (id: string) => {
      setPausedPollingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      showNotice('已停止自动轮询，可随时点击「恢复轮询」或「刷新进度」');
    },
    [showNotice],
  );

  const handleResumeVideoPolling = useCallback(
    async (id: string) => {
      pollStartedAtRef.current.set(id, Date.now());
      setPausedPollingIds((prev) => prev.filter((item) => item !== id));
      setTimedOutPollingIds((prev) => prev.filter((item) => item !== id));
      showNotice('已恢复自动轮询视频渲染进度');
      try {
        await pollVideo(id);
      } catch {
        // store error 已由 pollVideo 处理
      }
    },
    [pollVideo, showNotice],
  );

  const handlePolish = useCallback(
    async (styleOverride?: MediaPolishStyle) => {
      if (polishingKind !== null) return;
      const targetTab = activeTab;
      const chosenStyle = styleOverride ?? polishStyle;
      const rawPrompt = targetTab === 'image' ? imagePrompt : videoPrompt;
      setFormError(null);
      setPolishingKind(targetTab);
      try {
        const result = await enrichMediaPromptWithLlm(
          rawPrompt,
          targetTab,
          chosenStyle,
        );
        setPolishSuggestion({
          kind: targetTab,
          style: chosenStyle,
          prompt: result.prompt,
          usedLlm: result.usedLlm,
          originalPrompt: rawPrompt,
        });
      } catch {
        const fallbackPrompt =
          targetTab === 'image'
            ? enrichImagePrompt(rawPrompt)
            : enrichVideoPrompt(rawPrompt);
        setPolishSuggestion({
          kind: targetTab,
          style: chosenStyle,
          prompt: fallbackPrompt,
          usedLlm: false,
          originalPrompt: rawPrompt,
        });
      } finally {
        setPolishingKind((prev) => (prev === targetTab ? null : prev));
      }
    },
    [activeTab, imagePrompt, polishStyle, polishingKind, videoPrompt],
  );

  const handleAcceptPolish = useCallback(() => {
    if (!polishSuggestion || polishSuggestion.kind !== activeTab) return;
    const currentPrompt = activeTab === 'image' ? imagePrompt : videoPrompt;
    setUndoPolishState({ kind: activeTab, prompt: currentPrompt });
    if (activeTab === 'image') {
      setImagePrompt(polishSuggestion.prompt);
    } else {
      setVideoPrompt(polishSuggestion.prompt);
    }
    const usedLlm = polishSuggestion.usedLlm;
    setPolishSuggestion(null);
    showNotice(usedLlm ? '已由模型润色提示词' : '已采用本地规则润色提示词');
    focusPromptTextarea();
  }, [
    activeTab,
    focusPromptTextarea,
    imagePrompt,
    polishSuggestion,
    showNotice,
    videoPrompt,
  ]);

  const handleAppendPolish = useCallback(() => {
    if (!polishSuggestion || polishSuggestion.kind !== activeTab) return;
    const currentPrompt = activeTab === 'image' ? imagePrompt : videoPrompt;
    setUndoPolishState({ kind: activeTab, prompt: currentPrompt });
    const base = currentPrompt.trim();
    const merged = base
      ? base.includes('\n')
        ? `${base}\n${polishSuggestion.prompt}`
        : `${base.replace(/[，,。.!！]+$/, '')}，${polishSuggestion.prompt}`
      : polishSuggestion.prompt;
    if (activeTab === 'image') {
      setImagePrompt(merged);
    } else {
      setVideoPrompt(merged);
    }
    setPolishSuggestion(null);
    showNotice('已追加润色细节到提示词');
    focusPromptTextarea();
  }, [
    activeTab,
    focusPromptTextarea,
    imagePrompt,
    polishSuggestion,
    showNotice,
    videoPrompt,
  ]);

  const handleRetryPolish = useCallback(() => {
    if (!polishSuggestion) return;
    void handlePolish(polishSuggestion.style);
  }, [handlePolish, polishSuggestion]);

  const handleDismissPolish = useCallback(() => {
    setPolishSuggestion(null);
    focusPromptTextarea();
  }, [focusPromptTextarea]);

  const handleUndoPolish = useCallback(() => {
    if (!undoPolishState || undoPolishState.kind !== activeTab) return;
    if (activeTab === 'image') {
      setImagePrompt(undoPolishState.prompt);
    } else {
      setVideoPrompt(undoPolishState.prompt);
    }
    setUndoPolishState(null);
    showNotice('已撤销润色并恢复原提示词');
    focusPromptTextarea();
  }, [activeTab, focusPromptTextarea, showNotice, undoPolishState]);

  const handleContinueVideo = useCallback(
    async (item: MediaGeneration, activeUrl: string) => {
      if (continuingVideo) return;
      setContinuingVideo(true);
      setFormError(null);
      try {
        let lastFrameDataUrlExtracted: string;
        try {
          lastFrameDataUrlExtracted = await extractLastFrameFromVideoUrl(activeUrl);
        } catch (err) {
          if (item.thumbnailUrl) {
            lastFrameDataUrlExtracted = item.thumbnailUrl;
          } else {
            throw err;
          }
        }
        setStudioMode('media');
        setActiveTab('video');
        setVideoProvider(item.provider);
        setVideoProviderTouched(true);
        setVideoModel(item.model);
        setVideoModelTouched(true);
        setVideoAspectRatio(item.aspectRatio || '16:9');
        setVideoResolution(item.resolution || '1080p');
        setVideoDurationSecs(item.durationSecs ?? 5);
        setFirstFrameDataUrl(lastFrameDataUrlExtracted);
        setFirstFrameFromImageStudio(false);
        setLastFrameDataUrl(null);
        setVideoPrompt(buildVideoContinuationPrompt(item.prompt));
        setIsDraftBlank(true);
        setSelectedItemId(null);
        showNotice('已提取视频尾帧并填入首帧，可直接续写下一段');
        focusPromptTextarea();
      } catch (err) {
        setFormError(
          err instanceof Error
            ? `尾帧抽取失败：${err.message}`
            : '尾帧抽取失败，请重试',
        );
      } finally {
        setContinuingVideo(false);
      }
    },
    [continuingVideo, focusPromptTextarea, setActiveTab, setSelectedItemId, showNotice],
  );

  const handleToggleCameraMotion = useCallback(
    (motion: string) => {
      const nextMotion = cameraMotion === motion ? null : motion;
      setVideoPrompt((prev) =>
        toggleCameraMotionInPrompt(prev, cameraMotion, nextMotion),
      );
      setCameraMotion(nextMotion);
    },
    [cameraMotion],
  );

  const visibleError =
    storeError && storeError !== dismissedError ? storeError : null;
  const shouldRenderRail = !sidebarCollapsed || railMounted;
  const isRailVisuallyOpen = !sidebarCollapsed && railEntered;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Top Studio Mode Segmented Bar: AI 生图 | AI 生视频 | 长视频导演 */}
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background/95 px-3.5">
        <div
          role="group"
          aria-label="媒体工作台模式"
          className="inline-flex items-center gap-0.5 rounded-lg bg-muted/65 p-0.5"
        >
          <button
            type="button"
            aria-pressed={studioMode === 'media' && activeTab === 'image'}
            onClick={() => {
              setStudioMode('media');
              handleChangeTab('image');
            }}
            className={cn(
              'claw-press inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer',
              studioMode === 'media' && activeTab === 'image'
                ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <ImageIcon className="size-3.5 shrink-0" />
            <span>AI 生图</span>
          </button>

          <button
            type="button"
            aria-pressed={studioMode === 'media' && activeTab === 'video'}
            onClick={() => {
              setStudioMode('media');
              handleChangeTab('video');
            }}
            className={cn(
              'claw-press inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer',
              studioMode === 'media' && activeTab === 'video'
                ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <FilmIcon className="size-3.5 shrink-0" />
            <span>AI 生视频</span>
          </button>

          <button
            type="button"
            aria-pressed={studioMode === 'director'}
            onClick={() => setStudioMode('director')}
            className={cn(
              'claw-press inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer',
              studioMode === 'director'
                ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <ClapperboardIcon className="size-3.5 shrink-0" />
            <span>长视频导演</span>
          </button>
        </div>

        <span className="hidden text-[11px] text-muted-foreground sm:inline">
          {studioMode === 'director'
            ? 'AI 拆镜 · 定妆锚点 · 尾帧接力 · 本地合成'
            : activeTab === 'image'
              ? '高质感多模型生图与参考重绘'
              : '支持 5–15s 单镜与一键尾帧续写'}
        </span>
      </div>

      {studioMode === 'director' ? (
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <StoryboardDirectorView />
        </div>
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {/* Left 248px Collapsible Studio History Sidebar (200ms delayed unmount) */}
          {shouldRenderRail && (
            <div
              aria-hidden={sidebarCollapsed || undefined}
              className={
                isRailVisuallyOpen
                  ? 'h-full w-[248px] shrink-0 translate-x-0 overflow-hidden opacity-100 transition-[width,opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]'
                  : 'pointer-events-none h-full w-0 shrink-0 -translate-x-2 overflow-hidden opacity-0 transition-[width,opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]'
              }
            >
              <MediaHistoryRail
                activeTab={activeTab}
                items={activeItems}
                imageTotalCount={imageItems.length}
                videoTotalCount={videoItems.length}
                activeVideoCount={activeVideoCount}
                selectedItemId={displayedItem?.id ?? null}
                isDraftBlank={isDraftBlank}
                statusFilter={statusFilter}
                onChangeTab={handleChangeTab}
                onCollapse={() => setSidebarCollapsed(true)}
                onNewDraft={handleNewDraft}
                onChangeStatusFilter={setStatusFilter}
                onSelect={handleSelectHistoryItem}
                onDelete={handleDelete}
              />
            </div>
          )}

          {/* Right flex-1 Pure Studio Canvas + Centered Capsule Composer */}
          <main
            aria-label={activeTab === 'image' ? 'AI 绘画主画布' : 'AI 视频主画布'}
            className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
          >
            <MediaArtboardStage
              kind={activeTab}
              item={displayedItem}
              submitting={submittingKind === activeTab}
              continuingVideo={continuingVideo}
              sidebarCollapsed={sidebarCollapsed}
              pollingPaused={
                Boolean(displayedItem && pausedPollingIds.includes(displayedItem.id))
              }
              pollingTimedOut={
                Boolean(displayedItem && timedOutPollingIds.includes(displayedItem.id))
              }
              onExpandSidebar={() => setSidebarCollapsed(false)}
              onOpenDefaultModelSettings={() => openSettings('default-model')}
              onPickStarterPrompt={(sample) => {
                if (activeTab === 'image') setImagePrompt(sample);
                else setVideoPrompt(sample);
                setFormError(null);
                promptTextareaRef.current?.focus();
                focusPromptTextarea();
              }}
              onInspect={handleInspect}
              onHandoffToVideo={handleHandoffToVideo}
              onContinueVideo={handleContinueVideo}
              onUseAsReference={handleUseAsReference}
              onReuseParams={handleReuseParams}
              onFillPromptToComposer={handleFillPromptToComposer}
              onRetryItem={handleRetryFailedItem}
              onPollVideo={async (id) => {
                await pollVideo(id);
              }}
              onCancelPolling={handleCancelVideoPolling}
              onResumePolling={handleResumeVideoPolling}
              onDownload={handleDownload}
              onCopyPrompt={handleCopyPrompt}
              onDelete={handleDelete}
            />

        <MediaCapsuleComposer
          activeTab={activeTab}
          submitting={submittingKind === activeTab}
          polishing={polishingKind === activeTab}
          textareaRef={promptTextareaRef}
          enabledCustomProviders={enabledCustomProviders}
          providerCustomModels={providerCustomModels}
          providerHiddenModels={providerHiddenModels}
          recentGalleryImages={recentGalleryImages}
          visibleError={visibleError}
          formError={formError}
          notice={notice}
          onDismissVisibleError={() => {
            if (visibleError) setDismissedError(visibleError);
          }}
          onDismissFormError={() => setFormError(null)}
          onFormError={setFormError}
          onNotice={showNotice}
          prompt={activeTab === 'image' ? imagePrompt : videoPrompt}
          onChangePrompt={(val) => {
            if (activeTab === 'image') setImagePrompt(val);
            else setVideoPrompt(val);
            if (formError) setFormError(null);
          }}
          polishStyle={polishStyle}
          onChangePolishStyle={setPolishStyle}
          onPolish={handlePolish}
          polishSuggestion={polishSuggestion}
          onAcceptPolish={handleAcceptPolish}
          onAppendPolish={handleAppendPolish}
          onRetryPolish={handleRetryPolish}
          onDismissPolish={handleDismissPolish}
          canUndoPolish={
            Boolean(undoPolishState && undoPolishState.kind === activeTab)
          }
          onUndoPolish={handleUndoPolish}
          onSubmit={handleSubmit}
          imageProvider={imageProvider}
          imageModel={imageModel}
          imageAspectRatio={imageAspectRatio}
          imageResolution={imageResolution}
          imageCount={imageCount}
          negativePrompt={negativePrompt}
          sourceImageDataUrl={sourceImageDataUrl}
          strength={strength}
          onChangeImageProvider={(next) => {
            setImageProvider(next);
            setImageProviderTouched(true);
            if (next.startsWith('custom:')) {
              const custom = enabledCustomProviders.find((p) => p.id === next);
              if (custom) {
                const allVisible = getVisibleCustomProviderModels(
                  custom,
                  providerCustomModels,
                  providerHiddenModels,
                );
                if (!allVisible.includes(imageModel.trim())) {
                  const matchingModels = getVisibleCustomProviderModels(
                    custom,
                    providerCustomModels,
                    providerHiddenModels,
                    'image',
                  );
                  if (matchingModels.length > 0) {
                    setImageModel(matchingModels[0]!);
                    setImageModelTouched(true);
                    setDefaultImageModel(matchingModels[0]!);
                  }
                }
              }
            }
          }}
          onChangeImageModel={(nextModel, presetProvider) => {
            setImageModel(nextModel);
            setImageModelTouched(true);
            if (nextModel.trim()) {
              setDefaultImageModel(nextModel.trim());
            }
            if (presetProvider && !imageProviderTouched) {
              setImageProvider((prev) =>
                prev.startsWith('custom:') ? prev : presetProvider,
              );
            }
          }}
          onChangeImageAspectRatio={setImageAspectRatio}
          onChangeImageResolution={setImageResolution}
          onChangeImageCount={setImageCount}
          onChangeNegativePrompt={setNegativePrompt}
          onChangeSourceImage={setSourceImageDataUrl}
          onChangeStrength={setStrength}
          onHandoffToVideoFrame={handleHandoffToVideoFrame}
          videoProvider={videoProvider}
          videoModel={videoModel}
          videoAspectRatio={videoAspectRatio}
          videoDurationSecs={videoDurationSecs}
          videoResolution={videoResolution}
          cameraMotion={cameraMotion}
          firstFrameDataUrl={firstFrameDataUrl}
          firstFrameFromImageStudio={firstFrameFromImageStudio}
          lastFrameDataUrl={lastFrameDataUrl}
          onChangeVideoProvider={(next) => {
            setVideoProvider(next);
            setVideoProviderTouched(true);
            if (next.startsWith('custom:')) {
              const custom = enabledCustomProviders.find((p) => p.id === next);
              if (custom) {
                const allVisible = getVisibleCustomProviderModels(
                  custom,
                  providerCustomModels,
                  providerHiddenModels,
                );
                if (!allVisible.includes(videoModel.trim())) {
                  const matchingModels = getVisibleCustomProviderModels(
                    custom,
                    providerCustomModels,
                    providerHiddenModels,
                    'video',
                  );
                  if (matchingModels.length > 0) {
                    setVideoModel(matchingModels[0]!);
                    setVideoModelTouched(true);
                    setDefaultVideoModel(matchingModels[0]!);
                  }
                }
              }
            }
          }}
          onChangeVideoModel={(nextModel, presetProvider) => {
            setVideoModel(nextModel);
            setVideoModelTouched(true);
            if (nextModel.trim()) {
              setDefaultVideoModel(nextModel.trim());
            }
            if (presetProvider && !videoProviderTouched) {
              setVideoProvider((prev) =>
                prev.startsWith('custom:') ? prev : presetProvider,
              );
            }
          }}
          onChangeVideoAspectRatio={setVideoAspectRatio}
          onChangeVideoDuration={setVideoDurationSecs}
          onChangeVideoResolution={setVideoResolution}
          onToggleCameraMotion={handleToggleCameraMotion}
          onChangeFirstFrame={(val) => {
            setFirstFrameDataUrl(val);
            setFirstFrameFromImageStudio(false);
          }}
          onChangeLastFrame={setLastFrameDataUrl}
          onSwapVideoFrames={handleSwapVideoFrames}
        />
          </main>

          {/* Fullscreen Split-Stage Lightbox */}
          <MediaLightbox
            item={lightboxItem}
            hasPrevItem={hasLightboxPrevItem}
            hasNextItem={hasLightboxNextItem}
            galleryIndex={lightboxGalleryIndex >= 0 ? lightboxGalleryIndex : undefined}
            galleryTotal={lightboxGalleryItems.length}
            onPrevItem={handleLightboxPrevItem}
            onNextItem={handleLightboxNextItem}
            onClose={() => setLightboxItemId(null)}
            onHandoffToVideo={handleHandoffToVideo}
            onReuseParams={handleReuseParams}
            onRetryItem={handleRetryFailedItem}
            onUseAsReference={handleUseAsReference}
            onDownload={handleDownload}
            onCopyPrompt={handleCopyPrompt}
            onDelete={handleDelete}
          />
        </div>
      )}
    </div>
  );
}
