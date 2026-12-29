import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { MediaGeneration, MediaKind } from '@/types/media';
import { inferModelModality } from '@/components/settings/providerCatalog';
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
import { useWorkstationStore } from '@/stores/workstation';
import { isStaticProviderId } from '@/types/providers';

import { MediaArtboardStage } from './MediaArtboardStage';
import { MediaCapsuleComposer } from './MediaCapsuleComposer';
import { MediaHistoryRail } from './MediaHistoryRail';
import { MediaLightbox } from './MediaLightbox';
import {
  copyTextSafe,
  enrichImagePrompt,
  enrichVideoPrompt,
  extractCameraMotionFromPrompt,
  inferBuiltinProviderForModel,
  prioritizeActiveMediaItems,
  toggleCameraMotionInPrompt,
  type MediaStatusFilter,
} from './media-studio-helpers';

function matchesFilter(item: MediaGeneration, filter: MediaStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'succeeded') return item.status === 'succeeded';
  return item.status === 'queued' || item.status === 'running';
}

function getCustomProviderModelsForKind(
  provider: CustomProvider,
  kind: MediaKind,
): string[] {
  return provider.modelIds.filter((id) => inferModelModality(id) === kind);
}

/**
 * 为默认生图/生视频模型解析初始服务商与模型：
 * 1. 若默认模型已存在于启用且未停用的自定义服务商，优先归属该服务商；
 * 2. 否则推断内置服务商，若该内置服务商未配置 API Key 或已被停用，自动切换至首个拥有对应模态模型的自定义服务商及其首个匹配模型；
 * 3. 否则回退至内置服务商与默认模型。
 */
function resolveInitialMediaTarget(
  kind: MediaKind,
  defaultModelId: string,
  enabledCustomProviders: readonly CustomProvider[],
  keys: ProviderKeyStateMap,
  disabledProviders: readonly string[],
): { provider: string; model: string } {
  const fallbackModel = kind === 'image' ? 'gpt-image-1' : 'MiniMax-Hailuo-02';
  const trimmed = defaultModelId.trim() || fallbackModel;

  const matchedCustom = enabledCustomProviders.find((provider) =>
    provider.modelIds.includes(trimmed),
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
      const matchingModels = getCustomProviderModelsForKind(custom, kind);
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
 * - 右侧（flex-1 纯净画布）：52px 静谧顶栏 + 100% 原比例无裁剪展台 + 底部居中 max-w-3xl 胶囊创作器与 Popover 参数栏
 */
export function MediaStudioView() {
  const items = useMediaStore((s) => s.items);
  const activeTab = useMediaStore((s) => s.activeTab);
  const selectedItemId = useMediaStore((s) => s.selectedItemId);
  const handoffFirstFrame = useMediaStore((s) => s.handoffFirstFrame);
  const storeError = useMediaStore((s) => s.error);
  const setActiveTab = useMediaStore((s) => s.setActiveTab);
  const setSelectedItemId = useMediaStore((s) => s.setSelectedItemId);
  const clearHandoff = useMediaStore((s) => s.clearHandoff);
  const handoffImageToVideo = useMediaStore((s) => s.handoffImageToVideo);
  const createImage = useMediaStore((s) => s.createImage);
  const createVideo = useMediaStore((s) => s.createVideo);
  const pollVideo = useMediaStore((s) => s.pollVideo);
  const removeItem = useMediaStore((s) => s.removeItem);
  const saveToDisk = useMediaStore((s) => s.saveToDisk);

  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const keys = useProviderKeysStore((s) => s.keys);
  const customProviders = useCustomProvidersStore((s) => s.providers);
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

  // Layout & shared UI state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [railMounted, setRailMounted] = useState(true);
  const [railEntered, setRailEntered] = useState(true);
  const [isDraftBlank, setIsDraftBlank] = useState(false);
  const [statusFilter, setStatusFilter] = useState<MediaStatusFilter>('all');
  const [submittingKind, setSubmittingKind] = useState<MediaKind | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [lightboxItemId, setLightboxItemId] = useState<string | null>(null);

  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const pollingInFlightRef = useRef<Set<string>>(new Set());

  const focusPromptTextarea = useCallback(() => {
    window.requestAnimationFrame(() => {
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
    );
    setVideoProvider(resolved.provider);
    setVideoModel(resolved.model);
  }, [
    defaultVideoModel,
    disabledProviders,
    enabledCustomProviders,
    keys,
    videoModelTouched,
    videoProviderTouched,
  ]);

  // 接收「以此图生视频」首帧数据
  useEffect(() => {
    if (!handoffFirstFrame?.url) return;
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

  // 监听排队/渲染中的视频任务，每 2 秒自动轮询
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

  useEffect(() => {
    if (!activeVideoIdsKey) return;
    const ids = activeVideoIdsKey.split(',').filter(Boolean);
    const timer = window.setInterval(() => {
      const store = useMediaStore.getState();
      for (const id of ids) {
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
  }, [activeVideoIdsKey]);

  const imageItems = useMemo(
    () => items.filter((item) => item.kind === 'image'),
    [items],
  );
  const videoItems = useMemo(
    () => items.filter((item) => item.kind === 'video'),
    [items],
  );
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

  const handleHandoffToVideo = useCallback(
    (url: string, promptText: string) => {
      handoffImageToVideo(url, promptText);
      showNotice('已载入首帧参考图，进入 AI 视频工作台');
    },
    [handoffImageToVideo, showNotice],
  );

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

  const handlePolish = useCallback(() => {
    if (activeTab === 'image') {
      setImagePrompt((prev) => enrichImagePrompt(prev));
    } else {
      setVideoPrompt((prev) => enrichVideoPrompt(prev));
    }
    setFormError(null);
    focusPromptTextarea();
  }, [activeTab, focusPromptTextarea]);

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
    <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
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
          sidebarCollapsed={sidebarCollapsed}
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
          onUseAsReference={handleUseAsReference}
          onReuseParams={handleReuseParams}
          onPollVideo={async (id) => {
            await pollVideo(id);
          }}
          onDownload={handleDownload}
          onCopyPrompt={handleCopyPrompt}
          onDelete={handleDelete}
        />

        <MediaCapsuleComposer
          activeTab={activeTab}
          submitting={submittingKind === activeTab}
          textareaRef={promptTextareaRef}
          enabledCustomProviders={enabledCustomProviders}
          visibleError={visibleError}
          formError={formError}
          notice={notice}
          onDismissVisibleError={() => {
            if (visibleError) setDismissedError(visibleError);
          }}
          onDismissFormError={() => setFormError(null)}
          onFormError={setFormError}
          prompt={activeTab === 'image' ? imagePrompt : videoPrompt}
          onChangePrompt={(val) => {
            if (activeTab === 'image') setImagePrompt(val);
            else setVideoPrompt(val);
            if (formError) setFormError(null);
          }}
          onPolish={handlePolish}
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
              if (custom && !custom.modelIds.includes(imageModel.trim())) {
                const matchingModels = getCustomProviderModelsForKind(
                  custom,
                  'image',
                );
                if (matchingModels.length > 0) {
                  setImageModel(matchingModels[0]!);
                  setImageModelTouched(true);
                }
              }
            }
          }}
          onChangeImageModel={(nextModel, presetProvider) => {
            setImageModel(nextModel);
            setImageModelTouched(true);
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
              if (custom && !custom.modelIds.includes(videoModel.trim())) {
                const matchingModels = getCustomProviderModelsForKind(
                  custom,
                  'video',
                );
                if (matchingModels.length > 0) {
                  setVideoModel(matchingModels[0]!);
                  setVideoModelTouched(true);
                }
              }
            }
          }}
          onChangeVideoModel={(nextModel, presetProvider) => {
            setVideoModel(nextModel);
            setVideoModelTouched(true);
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
        />
      </main>

      {/* Fullscreen Split-Stage Lightbox */}
      <MediaLightbox
        item={lightboxItem}
        onClose={() => setLightboxItemId(null)}
        onHandoffToVideo={handleHandoffToVideo}
        onReuseParams={handleReuseParams}
        onUseAsReference={handleUseAsReference}
        onDownload={handleDownload}
        onCopyPrompt={handleCopyPrompt}
        onDelete={handleDelete}
      />
    </div>
  );
}
