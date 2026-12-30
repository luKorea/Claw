import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowRightIcon,
  BotIcon,
  BrainCircuitIcon,
  FilmIcon,
  ImageIcon,
  LanguagesIcon,
  Loader2Icon,
  MicIcon,
  Volume2Icon,
  VolumeXIcon,
  ZapIcon,
} from 'lucide-react';

import {
  DEFAULT_IMAGE_MODEL_ID,
  DEFAULT_VIDEO_MODEL_ID,
  useSettingsStore,
} from '@/stores/settings';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useModelsStore } from '@/stores/models';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { inferModelModality } from '@/components/settings/providerCatalog';
import { useConversations } from '@/hooks/useConversations';
import {
  resolveAvailableModelId,
  useAvailableModels,
} from '@/hooks/useAvailableModels';
import {
  clampVoiceSpeed,
  DEFAULT_VOICE_TTS_MODEL,
  discoverVoiceSttModels,
  getTtsState,
  MAX_VOICE_TTS_SPEED,
  MIN_VOICE_TTS_SPEED,
  resolveVoiceSttTarget,
  speakMessageText,
  stopSpeaking,
  subscribeTtsState,
  VOICE_STT_MODEL_PRESETS,
  VOICE_TTS_MODEL_PRESETS,
  VOICE_TTS_VOICES,
} from '@/lib/voice';
import { DEFAULT_THINKING_BUDGET } from '@/types/claude';
import {
  PRESET_IMAGE_MODELS,
  PRESET_VIDEO_MODELS,
  type MediaModelPreset,
} from '@/types/media';
import type { ModelInfo } from '@/types/providers';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

const FOLLOW_DEFAULT_SENTINEL = '__follow_default__';

const THINKING_BUDGET_PRESETS = [
  { label: '4k', value: 4096, hint: '轻量推理' },
  { label: '10k', value: 10000, hint: '均衡推荐' },
  { label: '16k', value: 16384, hint: '深度分析' },
  { label: '32k', value: 32768, hint: '复杂架构' },
] as const;

const VOICE_PREVIEW_MESSAGE_ID = 'settings-voice-preview';
const VOICE_PREVIEW_SAMPLE_TEXT =
  '你好，我是 Claw 智能助手。当前语音朗读清晰自然，你可以随时调整语速或切换音色。';
const VOICE_SPEED_PRESETS = [0.75, 1, 1.25, 1.5, 1.75] as const;

interface CustomRelayMediaModel {
  id: string;
  providerName: string;
}

interface MediaRoleModelControlProps {
  id: string;
  customInputLabel: string;
  value: string;
  fallbackId: string;
  presets: readonly MediaModelPreset[];
  customRelayModels?: readonly CustomRelayMediaModel[];
  placeholder: string;
  onChange: (modelId: string) => void;
}

function MediaRoleModelControl({
  id,
  customInputLabel,
  value,
  fallbackId,
  presets,
  customRelayModels = [],
  placeholder,
  onChange,
}: MediaRoleModelControlProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const presetIds = useMemo(
    () => new Set(presets.map((item) => item.id)),
    [presets],
  );
  const relayOptions = useMemo(
    () => customRelayModels.filter((item) => !presetIds.has(item.id)),
    [customRelayModels, presetIds],
  );
  const isPreset = presetIds.has(value);
  const isRelayModel = relayOptions.some((item) => item.id === value);

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(fallbackId);
      if (value !== fallbackId) {
        onChange(fallbackId);
      }
      return;
    }
    setDraft(trimmed);
    if (trimmed !== value) {
      onChange(trimmed);
    }
  };

  const isDraftDirty = draft.trim() !== value;

  return (
    <div className="flex w-full shrink-0 flex-col gap-2 @[560px]:w-64">
      <Select
        value={value}
        onValueChange={(next) => {
          setDraft(next);
          onChange(next);
        }}
      >
        <SelectTrigger id={id} aria-label={id} className="w-full">
          <SelectValue placeholder="选择预设模型" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>推荐模型</SelectLabel>
            {presets.map((preset) => (
              <SelectItem key={preset.id} value={preset.id}>
                <span className="flex items-center gap-2">
                  <span>{preset.label}</span>
                  {preset.badge && (
                    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      {preset.badge}
                    </span>
                  )}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
          {relayOptions.length > 0 && (
            <SelectGroup>
              <SelectLabel>自定义中转站模型</SelectLabel>
              {relayOptions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-xs">{item.id}</span>
                    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
                      {item.providerName}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {!isPreset && !isRelayModel && value && (
            <SelectGroup>
              <SelectLabel>自定义中转模型</SelectLabel>
              <SelectItem value={value}>{value}</SelectItem>
            </SelectGroup>
          )}
        </SelectContent>
      </Select>
      <div className="flex items-center gap-1.5">
        <Input
          aria-label={customInputLabel}
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            }
          }}
          className="h-8 flex-1 font-mono text-xs"
        />
        {isDraftDirty && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-8 shrink-0 px-2 text-xs"
            onMouseDown={(e) => e.preventDefault()}
            onClick={commitDraft}
          >
            应用
          </Button>
        )}
      </div>
    </div>
  );
}

interface RoleModelSelectProps {
  id: string;
  value: string;
  allowFollowDefault?: boolean;
  groupedModels: Record<string, ModelInfo[]>;
  disabled?: boolean;
  onChange: (modelId: string) => void;
}

function RoleModelSelect({
  id,
  value,
  allowFollowDefault = false,
  groupedModels,
  disabled = false,
  onChange,
}: RoleModelSelectProps) {
  const selectValue = allowFollowDefault && !value ? FOLLOW_DEFAULT_SENTINEL : value;

  return (
    <Select
      value={selectValue}
      disabled={disabled}
      onValueChange={(next) =>
        onChange(next === FOLLOW_DEFAULT_SENTINEL ? '' : next)
      }
    >
      <SelectTrigger
        id={id}
        aria-label={id}
        className="w-full shrink-0 @[560px]:w-64"
      >
        <SelectValue placeholder="选择模型" />
      </SelectTrigger>
      <SelectContent>
        {allowFollowDefault && (
          <SelectGroup>
            <SelectLabel>默认策略</SelectLabel>
            <SelectItem value={FOLLOW_DEFAULT_SENTINEL}>
              跟随默认助手模型
            </SelectItem>
          </SelectGroup>
        )}
        {Object.entries(groupedModels).map(([group, models]) => (
          <SelectGroup key={group}>
            <SelectLabel>{group}</SelectLabel>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                <span className="flex items-center gap-2">
                  <span>{m.label}</span>
                  {m.supportsThinking && (
                    <span className="rounded bg-primary/10 px-1 text-[10px] text-primary">
                      推理
                    </span>
                  )}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

interface DefaultModelsPanelProps {
  onNavigateToProviders?: () => void;
}

export function DefaultModelsPanel({
  onNavigateToProviders,
}: DefaultModelsPanelProps) {
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const quickModel = useSettingsStore((s) => s.quickModel);
  const setQuickModel = useSettingsStore((s) => s.setQuickModel);
  const translationModel = useSettingsStore((s) => s.translationModel);
  const setTranslationModel = useSettingsStore((s) => s.setTranslationModel);
  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);
  const defaultThinkingEnabled = useSettingsStore((s) => s.defaultThinkingEnabled);
  const setDefaultThinkingEnabled = useSettingsStore(
    (s) => s.setDefaultThinkingEnabled,
  );
  const defaultThinkingBudget = useSettingsStore((s) => s.defaultThinkingBudget);
  const setDefaultThinkingBudget = useSettingsStore(
    (s) => s.setDefaultThinkingBudget,
  );
  const voiceSttModel = useSettingsStore((s) => s.voiceSttModel);
  const setVoiceSttModel = useSettingsStore((s) => s.setVoiceSttModel);
  const voiceTtsEngine = useSettingsStore((s) => s.voiceTtsEngine);
  const setVoiceTtsEngine = useSettingsStore((s) => s.setVoiceTtsEngine);
  const voiceTtsModel = useSettingsStore((s) => s.voiceTtsModel);
  const setVoiceTtsModel = useSettingsStore((s) => s.setVoiceTtsModel);
  const voiceTtsVoice = useSettingsStore((s) => s.voiceTtsVoice);
  const setVoiceTtsVoice = useSettingsStore((s) => s.setVoiceTtsVoice);
  const voiceTtsSpeed = useSettingsStore((s) => s.voiceTtsSpeed);
  const setVoiceTtsSpeed = useSettingsStore((s) => s.setVoiceTtsSpeed);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const providerCustomModels = useSettingsStore((s) => s.providerCustomModels);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const providerKeys = useProviderKeysStore((s) => s.keys);
  const dynamicModelsByProvider = useModelsStore((s) => s.byProvider);

  const ttsState = useSyncExternalStore(
    subscribeTtsState,
    getTtsState,
    getTtsState,
  );
  const isVoicePreviewActive =
    ttsState.messageId === VOICE_PREVIEW_MESSAGE_ID &&
    (ttsState.status === 'speaking' || ttsState.status === 'loading');
  const isVoicePreviewLoading =
    ttsState.messageId === VOICE_PREVIEW_MESSAGE_ID &&
    ttsState.status === 'loading';
  const voicePreviewFeedback =
    ttsState.messageId === VOICE_PREVIEW_MESSAGE_ID
      ? ttsState.error || ttsState.notice
      : null;

  const [sttDraft, setSttDraft] = useState(voiceSttModel);
  const [ttsModelDraft, setTtsModelDraft] = useState(voiceTtsModel);

  useEffect(() => {
    setSttDraft(voiceSttModel);
  }, [voiceSttModel]);

  useEffect(() => {
    setTtsModelDraft(voiceTtsModel);
  }, [voiceTtsModel]);

  const discoveredSttModels = useMemo(() => {
    void disabledProviders;
    void providerCustomModels;
    void customProviders;
    void providerKeys;
    void dynamicModelsByProvider;
    return discoverVoiceSttModels();
  }, [
    customProviders,
    disabledProviders,
    dynamicModelsByProvider,
    providerCustomModels,
    providerKeys,
  ]);

  const resolvedSttTarget = useMemo(() => {
    void voiceSttModel;
    void disabledProviders;
    void providerCustomModels;
    void customProviders;
    void providerKeys;
    void dynamicModelsByProvider;
    return resolveVoiceSttTarget();
  }, [
    customProviders,
    disabledProviders,
    dynamicModelsByProvider,
    providerCustomModels,
    providerKeys,
    voiceSttModel,
  ]);

  const sttQuickOptions = useMemo(() => {
    const merged: string[] = [...VOICE_STT_MODEL_PRESETS];
    for (const item of discoveredSttModels) {
      if (!merged.includes(item.modelId)) {
        merged.push(item.modelId);
      }
    }
    return merged.slice(0, 6);
  }, [discoveredSttModels]);

  const commitSttDraft = () => {
    const trimmed = sttDraft.trim();
    setSttDraft(trimmed);
    if (trimmed !== voiceSttModel) {
      setVoiceSttModel(trimmed);
    }
  };

  const commitTtsModelDraft = () => {
    const trimmed = ttsModelDraft.trim() || DEFAULT_VOICE_TTS_MODEL;
    setTtsModelDraft(trimmed);
    if (trimmed !== voiceTtsModel) {
      setVoiceTtsModel(trimmed);
    }
  };

  const effectiveVoiceSpeed = clampVoiceSpeed(voiceTtsSpeed);

  const handleToggleVoicePreview = () => {
    if (isVoicePreviewActive) {
      stopSpeaking();
      return;
    }
    void speakMessageText(VOICE_PREVIEW_MESSAGE_ID, VOICE_PREVIEW_SAMPLE_TEXT, {
      engine: voiceTtsEngine,
      model: ttsModelDraft.trim() || voiceTtsModel || DEFAULT_VOICE_TTS_MODEL,
      voice: voiceTtsVoice,
      speed: effectiveVoiceSpeed,
    });
  };

  const conv = useConversations();
  const {
    grouped: groupedModels,
    flat,
    configuredProviders,
    hasAvailableModels,
  } = useAvailableModels();

  const { customRelayImageModels, customRelayVideoModels } = useMemo(() => {
    const disabledSet = new Set(disabledProviders);
    const seenImage = new Set<string>();
    const seenVideo = new Set<string>();
    const imageModels: CustomRelayMediaModel[] = [];
    const videoModels: CustomRelayMediaModel[] = [];

    for (const provider of customProviders) {
      if (!provider.enabled || disabledSet.has(provider.id)) continue;
      for (const modelId of provider.modelIds) {
        const modality = inferModelModality(modelId);
        if (modality === 'image' && !seenImage.has(modelId)) {
          seenImage.add(modelId);
          imageModels.push({ id: modelId, providerName: provider.name });
        } else if (modality === 'video' && !seenVideo.has(modelId)) {
          seenVideo.add(modelId);
          videoModels.push({ id: modelId, providerName: provider.name });
        }
      }
    }

    return {
      customRelayImageModels: imageModels,
      customRelayVideoModels: videoModels,
    };
  }, [customProviders, disabledProviders]);

  const resolvedDefaultModel =
    resolveAvailableModelId(defaultModel, flat) ?? defaultModel;

  const selectedModelInfo = useMemo(
    () => flat.find((m) => m.id === resolvedDefaultModel) ?? null,
    [flat, resolvedDefaultModel],
  );

  const [budgetInput, setBudgetInput] = useState(String(defaultThinkingBudget));

  useEffect(() => {
    setBudgetInput(String(defaultThinkingBudget));
  }, [defaultThinkingBudget]);

  const commitBudget = () => {
    const raw = budgetInput.trim();
    if (!raw) {
      const fallback = defaultThinkingBudget || DEFAULT_THINKING_BUDGET;
      setBudgetInput(String(fallback));
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      const fallback = defaultThinkingBudget || DEFAULT_THINKING_BUDGET;
      setBudgetInput(String(fallback));
      return;
    }
    const clamped = Math.min(64000, Math.max(1024, Math.round(parsed)));
    setDefaultThinkingBudget(clamped);
    setBudgetInput(String(clamped));
  };

  useEffect(() => {
    if (resolvedDefaultModel !== defaultModel && hasAvailableModels) {
      setDefaultModel(resolvedDefaultModel);
    }
  }, [defaultModel, hasAvailableModels, resolvedDefaultModel, setDefaultModel]);

  return (
    <div className="@container space-y-6">
      {!hasAvailableModels && (
        <div className="claw-panel-enter flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-amber-500/40 bg-amber-500/8 px-4 py-3">
          <p className="text-xs text-amber-800 dark:text-amber-300">
            尚未检测到已启用的模型，请先在「模型服务」中配置 API 密钥或接入本地模型。
          </p>
          {onNavigateToProviders && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="claw-press"
              onClick={onNavigateToProviders}
            >
              前往配置模型服务
              <ArrowRightIcon className="size-3.5" />
            </Button>
          )}
        </div>
      )}

      {/* 5-Role Routing Cards */}
      <div className="space-y-3">
        {/* 1. 默认助手模型 */}
        <section className="group rounded-xl border bg-card p-4 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
          <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-center @[560px]:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105">
                <BotIcon className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="默认助手模型" className="text-sm font-semibold">
                    默认助手模型
                  </Label>
                  {selectedModelInfo && (
                    <Badge variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                      {selectedModelInfo.groupLabel}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  新建会话默认使用的主力模型，可在聊天页顶部按单个会话自由切换。
                </p>
              </div>
            </div>
            <RoleModelSelect
              id="默认助手模型"
              value={resolvedDefaultModel}
              groupedModels={groupedModels}
              disabled={!hasAvailableModels}
              onChange={setDefaultModel}
            />
          </div>
        </section>

        {/* 2. 话题命名与快问模型 */}
        <section className="group rounded-xl border bg-card p-4 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
          <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-center @[560px]:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/12 text-amber-600 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 dark:text-amber-400">
                <ZapIcon className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor="话题命名与快问模型" className="text-sm font-semibold">
                  话题命名与快问模型
                </Label>
                <p className="text-xs text-muted-foreground">
                  用于自动标题、<code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">/compact</code> 压缩与 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">⌥+Space</code> 快问，推荐使用高速低价模型。
                </p>
              </div>
            </div>
            <RoleModelSelect
              id="话题命名与快问模型"
              value={quickModel}
              allowFollowDefault
              groupedModels={groupedModels}
              disabled={!hasAvailableModels}
              onChange={setQuickModel}
            />
          </div>
        </section>

        {/* 3. 翻译与划词模型 */}
        <section className="group rounded-xl border bg-card p-4 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
          <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-center @[560px]:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 dark:text-emerald-400">
                <LanguagesIcon className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <Label htmlFor="翻译与划词模型" className="text-sm font-semibold">
                  翻译与划词模型
                </Label>
                <p className="text-xs text-muted-foreground">
                  用于 Spotlight 中英互译、润色与文本改写任务。
                </p>
              </div>
            </div>
            <RoleModelSelect
              id="翻译与划词模型"
              value={translationModel}
              allowFollowDefault
              groupedModels={groupedModels}
              disabled={!hasAvailableModels}
              onChange={setTranslationModel}
            />
          </div>
        </section>

        {/* 4. 默认生图模型 */}
        <section className="group rounded-xl border bg-card p-4 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
          <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-start @[560px]:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/12 text-sky-600 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 dark:text-sky-400">
                <ImageIcon className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="默认生图模型" className="text-sm font-semibold">
                    默认生图模型
                  </Label>
                  <Badge variant="secondary" className="max-w-full truncate px-1.5 py-0 font-mono text-[10px] transition-colors">
                    {defaultImageModel}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  用于 AI 视觉工坊的文生图与图生图创作，支持 OpenAI / MiniMax 及任意中转站自定义模型 ID。
                </p>
              </div>
            </div>
            <MediaRoleModelControl
              id="默认生图模型"
              customInputLabel="自定义默认生图模型 ID"
              value={defaultImageModel}
              fallbackId={DEFAULT_IMAGE_MODEL_ID}
              presets={PRESET_IMAGE_MODELS}
              customRelayModels={customRelayImageModels}
              placeholder="输入任意生图模型 ID（如 flux-pro-1.1）"
              onChange={setDefaultImageModel}
            />
          </div>
        </section>

        {/* 5. 默认生视频模型 */}
        <section className="group rounded-xl border bg-card p-4 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
          <div className="flex flex-col gap-3 @[560px]:flex-row @[560px]:items-start @[560px]:justify-between">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 text-violet-600 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 dark:text-violet-400">
                <FilmIcon className="size-4" />
              </div>
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="默认生视频模型" className="text-sm font-semibold">
                    默认生视频模型
                  </Label>
                  <Badge variant="secondary" className="max-w-full truncate px-1.5 py-0 font-mono text-[10px] transition-colors">
                    {defaultVideoModel}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  用于 AI 视频导演台的文生视频与首尾帧图生视频，自动对接异步任务轮询与视频导出。
                </p>
              </div>
            </div>
            <MediaRoleModelControl
              id="默认生视频模型"
              customInputLabel="自定义默认生视频模型 ID"
              value={defaultVideoModel}
              fallbackId={DEFAULT_VIDEO_MODEL_ID}
              presets={PRESET_VIDEO_MODELS}
              customRelayModels={customRelayVideoModels}
              placeholder="输入任意视频模型 ID（如 MiniMax-Hailuo-02）"
              onChange={setDefaultVideoModel}
            />
          </div>
        </section>
      </div>

      {/* Reasoning & Thinking Defaults */}
      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
              <BrainCircuitIcon className="size-4" />
            </div>
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold">推理与思考默认配置</h4>
              <p className="text-xs text-muted-foreground">
                新会话默认开启 Extended Thinking / Reasoning（仅对支持深度思考的模型生效）。
              </p>
            </div>
          </div>
          <Switch
            aria-label="默认启用思考模式"
            checked={defaultThinkingEnabled}
            onCheckedChange={setDefaultThinkingEnabled}
          />
        </div>

        <div
          className={cn(
            'space-y-2.5 border-t pt-4 transition-opacity duration-200',
            defaultThinkingEnabled ? 'opacity-100' : 'opacity-85',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="thinking-budget-input" className="text-xs font-medium">
              默认思考预算 (tokens)
            </Label>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {defaultThinkingBudget.toLocaleString()} tokens
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {THINKING_BUDGET_PRESETS.map((preset) => {
              const active = defaultThinkingBudget === preset.value;
              return (
                <button
                  key={preset.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDefaultThinkingBudget(preset.value)}
                  className={cn(
                    'claw-press flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
                    active
                      ? 'border-primary bg-primary/10 text-primary shadow-2xs ring-1 ring-primary/20'
                      : 'border-border bg-background text-foreground hover:border-primary/35 hover:bg-muted/60',
                  )}
                >
                  <span>{preset.label}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {preset.hint}
                  </span>
                </button>
              );
            })}

            <div className="ml-auto flex items-center gap-2">
              <span className="text-xs text-muted-foreground">自定义</span>
              <Input
                id="thinking-budget-input"
                type="number"
                min={1024}
                max={64000}
                step={1024}
                value={budgetInput}
                onChange={(e) => setBudgetInput(e.target.value)}
                onBlur={commitBudget}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitBudget();
                  }
                }}
                className="h-8 w-28 font-mono text-xs tabular-nums"
              />
            </div>
          </div>

          <p className="text-[11px] text-muted-foreground">
            较大的思考预算允许模型进行更深入的链路推演；Anthropic 接口会自动将 max_tokens 放大至至少 2× 预算。
          </p>
        </div>
      </section>

      {/* Voice Input (STT) & Speech Playback (TTS) Settings */}
      <section
        data-testid="voice-settings-section"
        className="space-y-4 rounded-xl border bg-card p-5 shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/30 hover:shadow-xs"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <MicIcon className="size-4" />
            </div>
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold">语音输入与朗读</h4>
              <p className="text-xs text-muted-foreground">
                配置麦克风转写模型与消息朗读引擎；未配置云端语音时自动无缝降级为系统语音能力。
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant={isVoicePreviewActive ? 'secondary' : 'outline'}
            size="sm"
            data-testid="voice-preview-button"
            className="claw-press shrink-0 gap-1.5"
            onClick={handleToggleVoicePreview}
          >
            {isVoicePreviewLoading ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : isVoicePreviewActive ? (
              <VolumeXIcon className="size-3.5" />
            ) : (
              <Volume2Icon className="size-3.5" />
            )}
            <span>
              {isVoicePreviewLoading
                ? '合成中…'
                : isVoicePreviewActive
                  ? '停止试听'
                  : '试听效果'}
            </span>
          </Button>
        </div>

        {/* STT 模型配置 */}
        <div className="space-y-2 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="voice-stt-model-input" className="text-xs font-medium">
              语音转写模型 (STT)
            </Label>
            <span className="text-[11px] text-muted-foreground">
              {resolvedSttTarget
                ? `当前匹配：${resolvedSttTarget.providerLabel} · ${resolvedSttTarget.model}`
                : '当前将使用系统语音识别'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              id="voice-stt-model-input"
              aria-label="语音转写模型 (STT)"
              value={sttDraft}
              placeholder="留空自动匹配 whisper-1 / 中转站语音模型"
              onChange={(e) => setSttDraft(e.target.value)}
              onBlur={commitSttDraft}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitSttDraft();
                }
              }}
              className="h-8 flex-1 font-mono text-xs"
            />
            {sttDraft.trim() !== voiceSttModel && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 shrink-0 px-2.5 text-xs"
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitSttDraft}
              >
                应用
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={!voiceSttModel}
              onClick={() => {
                setSttDraft('');
                setVoiceSttModel('');
              }}
              className={cn(
                'claw-press rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                !voiceSttModel
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
              )}
            >
              自动匹配
            </button>
            {sttQuickOptions.map((modelId) => {
              const active = voiceSttModel === modelId;
              return (
                <button
                  key={modelId}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSttDraft(modelId);
                    setVoiceSttModel(modelId);
                  }}
                  className={cn(
                    'claw-press rounded-md border px-2 py-1 font-mono text-[11px] transition-colors',
                    active
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
                  )}
                >
                  {modelId}
                </button>
              );
            })}
          </div>
        </div>

        {/* TTS 引擎切换 */}
        <div className="space-y-2.5 border-t pt-4">
          <Label className="text-xs font-medium">消息朗读引擎 (TTS)</Label>
          <div className="grid grid-cols-1 gap-2 @[500px]:grid-cols-2">
            <button
              type="button"
              aria-pressed={voiceTtsEngine === 'system'}
              onClick={() => setVoiceTtsEngine('system')}
              className={cn(
                'claw-press flex flex-col items-start gap-0.5 rounded-xl border p-3 text-left transition-all',
                voiceTtsEngine === 'system'
                  ? 'border-primary bg-primary/8 text-foreground ring-1 ring-primary/20'
                  : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
              )}
            >
              <span className="text-xs font-semibold text-foreground">
                系统免费语音
              </span>
              <span className="text-[11px] text-muted-foreground">
                零成本离线朗读，自动选择系统自然中文语音包
              </span>
            </button>

            <button
              type="button"
              aria-pressed={voiceTtsEngine === 'api'}
              onClick={() => setVoiceTtsEngine('api')}
              className={cn(
                'claw-press flex flex-col items-start gap-0.5 rounded-xl border p-3 text-left transition-all',
                voiceTtsEngine === 'api'
                  ? 'border-primary bg-primary/8 text-foreground ring-1 ring-primary/20'
                  : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
              )}
            >
              <span className="text-xs font-semibold text-foreground">
                AI 高清语音
              </span>
              <span className="text-[11px] text-muted-foreground">
                调用 OpenAI / 中转站 TTS 模型，接口不可用时自动降级系统语音
              </span>
            </button>
          </div>
        </div>

        {/* AI 高清语音模型与音色 */}
        {voiceTtsEngine === 'api' && (
          <div className="space-y-3 rounded-xl border border-border/80 bg-surface-subtle/60 p-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="voice-tts-model-input" className="text-xs font-medium">
                TTS 模型
              </Label>
              <div className="flex flex-wrap items-center gap-1.5">
                {VOICE_TTS_MODEL_PRESETS.map((preset) => {
                  const active = voiceTtsModel === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setTtsModelDraft(preset);
                        setVoiceTtsModel(preset);
                      }}
                      className={cn(
                        'claw-press rounded-md border px-2 py-1 font-mono text-[11px] transition-colors',
                        active
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
                      )}
                    >
                      {preset}
                    </button>
                  );
                })}
                <Input
                  id="voice-tts-model-input"
                  aria-label="TTS 模型"
                  value={ttsModelDraft}
                  placeholder="tts-1"
                  onChange={(e) => setTtsModelDraft(e.target.value)}
                  onBlur={commitTtsModelDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTtsModelDraft();
                    }
                  }}
                  className="h-7.5 min-w-36 flex-1 font-mono text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">音色选择</Label>
              <div className="grid grid-cols-2 gap-1.5 @[480px]:grid-cols-3">
                {VOICE_TTS_VOICES.map((voiceOption) => {
                  const active = voiceTtsVoice === voiceOption.id;
                  return (
                    <button
                      key={voiceOption.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setVoiceTtsVoice(voiceOption.id)}
                      className={cn(
                        'claw-press flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                          : 'border-border bg-background text-foreground hover:border-primary/35 hover:bg-muted/50',
                      )}
                    >
                      <span className="font-mono font-medium">{voiceOption.id}</span>
                      <span className="text-[10.5px] text-muted-foreground">
                        {voiceOption.hint}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* 语速滑块 */}
        <div className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="voice-tts-speed-slider" className="text-xs font-medium">
              朗读语速
            </Label>
            <span className="font-mono text-xs font-medium text-foreground tabular-nums">
              {effectiveVoiceSpeed.toFixed(2)}x
            </span>
          </div>
          <input
            id="voice-tts-speed-slider"
            type="range"
            aria-label="朗读语速"
            min={MIN_VOICE_TTS_SPEED}
            max={MAX_VOICE_TTS_SPEED}
            step={0.05}
            value={Math.min(
              MAX_VOICE_TTS_SPEED,
              Math.max(MIN_VOICE_TTS_SPEED, effectiveVoiceSpeed),
            )}
            onChange={(e) => setVoiceTtsSpeed(clampVoiceSpeed(Number(e.target.value)))}
            className="h-1.5 w-full cursor-pointer accent-primary"
          />
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            {VOICE_SPEED_PRESETS.map((speedVal) => {
              const active = Math.abs(effectiveVoiceSpeed - speedVal) < 0.01;
              return (
                <button
                  key={speedVal}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setVoiceTtsSpeed(speedVal)}
                  className={cn(
                    'claw-press rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors',
                    active
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-background text-muted-foreground hover:border-primary/35 hover:text-foreground',
                  )}
                >
                  {speedVal}x
                </button>
              );
            })}
          </div>
          {voicePreviewFeedback && (
            <p
              data-testid="voice-preview-feedback"
              className="rounded-lg bg-muted/70 px-2.5 py-1.5 text-[11px] text-muted-foreground"
            >
              {voicePreviewFeedback}
            </p>
          )}
        </div>
      </section>

      {/* Summary Footer */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-surface-subtle/70 px-4 py-3 text-xs text-muted-foreground tabular-nums">
        <span>本地会话：{conv.list.length}</span>
        <span>·</span>
        <span>已配置内置服务商：{configuredProviders.size}</span>
        <span>·</span>
        <span>当前可用模型：{flat.length}</span>
      </div>
    </div>
  );
}
