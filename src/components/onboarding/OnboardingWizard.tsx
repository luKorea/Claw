/**
 * Claw 首次启动 2 步 BYOK 引导向导（OnboardingWizard）
 *
 * Step 1 — 连接你的第一个模型（30 秒开跑）：
 *   1. 中转站 / 分享码一键接入（默认推荐）：支持粘贴 `claw-provider://v1/...` 分享码或常用预设，
 *      点击「测试连接并拉取模型」后自动保存服务商与密钥，并按模态自动分配默认对话 / 生图 / 生视频模型。
 *   2. 官方平台直连：Anthropic / OpenAI / DeepSeek / MiniMax，带官方控制台拿 Key 链接。
 *   3. 本机 Ollama / LM Studio 免 Key 体验：自动探测本地模型，一键启用免费离线对话。
 *
 * Step 2 — 个性化工作台（可选，1 键完成）：
 *   可选绑定首个本地项目工作区 + 明暗外观 + 6 套强调色预设 -> 点击「开始使用 Claw」进入主工作台。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CpuIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FolderOpenIcon,
  KeyRoundIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PlayIcon,
  RefreshCwIcon,
  ServerIcon,
  Share2Icon,
  SparklesIcon,
  SunIcon,
} from 'lucide-react';

import {
  BUILTIN_PROVIDER_META,
  LOCAL_RUNTIME_META,
  QUICK_PROVIDER_PRESETS,
  inferModelModality,
  type QuickProviderPreset,
} from '@/components/settings/providerCatalog';
import {
  defaultFallbackModelForProtocol,
  pickBestProbeModels,
  selectAutoSyncModels,
} from '@/components/settings/providerProbe';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { testCustomProviderChat } from '@/lib/customProviders';
import { openExternalUrl } from '@/lib/external-links';
import { useI18n, type I18nKey, type I18nVars } from '@/lib/i18n';
import { listCustomProviderModels, setApiKey } from '@/lib/keyring';
import { pickLocalDirectory } from '@/lib/local-picker';
import {
  decodeProviderShareCode,
  isProviderShareCode,
} from '@/lib/provider-share';
import { cn } from '@/lib/utils';
import { discoverLocalModels } from '@/lib/workstation';
import {
  normalizeBaseUrl,
  useCustomProvidersStore,
  type CustomProviderProtocol,
  type CustomProviderStreamMode,
} from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore, type Theme } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import {
  ALL_PROVIDER_IDS,
  getFirstModelForProvider,
  makeCustomModelId,
  type StaticProviderId,
} from '@/types/providers';
import type {
  LocalModelDiscovery,
  LocalModelRuntime,
  ThemePreset,
} from '@/types/workstation';

export interface OnboardingWizardProps {
  onComplete: () => void;
  onSkip: () => void;
  onRestoreFromBackup: () => void;
}

type ConnectMode = 'relay' | 'official' | 'local';

interface ConnectionSummary {
  providerName: string;
  chatModel: string;
  imageModel: string | null;
  videoModel: string | null;
  totalModels: number;
}

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';
const LOCAL_LOOPBACK_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i;
const AUTH_ERROR_RE =
  /\b(401|402|403)\b|invalid_api_key|unauthorized|authentication_error|permission_error|insufficient/i;

const OFFICIAL_KEY_CONSOLE_URLS: Record<StaticProviderId, string> = {
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  deepseek: 'https://platform.deepseek.com/api_keys',
  minimaxi: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
};

const RELAY_PRESET_ORDER = [
  'newapi',
  'openrouter',
  'siliconflow',
  'volcengine',
  'dashscope',
  'custom',
] as const;

const RELAY_PRESET_LABEL_KEYS: Record<string, I18nKey> = {
  newapi: 'onboarding.preset.newapi',
  openrouter: 'onboarding.preset.openrouter',
  siliconflow: 'onboarding.preset.siliconflow',
  volcengine: 'onboarding.preset.volcengine',
  dashscope: 'onboarding.preset.dashscope',
  custom: 'onboarding.preset.custom',
};

const PROTOCOL_KEYS: Record<CustomProviderProtocol, I18nKey> = {
  'openai-compatible': 'onboarding.protocol.openai',
  'anthropic-compatible': 'onboarding.protocol.anthropic',
};

const PROVIDER_DESC_KEYS: Record<StaticProviderId, I18nKey> = {
  anthropic: 'onboarding.providerDesc.anthropic',
  openai: 'onboarding.providerDesc.openai',
  deepseek: 'onboarding.providerDesc.deepseek',
  minimaxi: 'onboarding.providerDesc.minimaxi',
};

const LOCAL_DESC_KEYS: Record<LocalModelRuntime, I18nKey> = {
  ollama: 'onboarding.localDesc.ollama',
  lmstudio: 'onboarding.localDesc.lmstudio',
};

const THEME_OPTIONS: ReadonlyArray<{
  id: Theme;
  labelKey: I18nKey;
  subtitleKey: I18nKey;
  icon: typeof SunIcon;
}> = [
  {
    id: 'system',
    labelKey: 'display.themeSystem',
    subtitleKey: 'onboarding.themeSystemSub',
    icon: MonitorIcon,
  },
  {
    id: 'light',
    labelKey: 'display.themeLight',
    subtitleKey: 'onboarding.themeLightSub',
    icon: SunIcon,
  },
  {
    id: 'dark',
    labelKey: 'display.themeDark',
    subtitleKey: 'onboarding.themeDarkSub',
    icon: MoonIcon,
  },
];

const ACCENT_PRESETS: ReadonlyArray<{
  id: ThemePreset;
  labelKey: I18nKey;
  lightHex: string;
  darkHex: string;
}> = [
  {
    id: 'cobalt-blue',
    labelKey: 'display.preset.cobaltBlue',
    lightHex: '#044AE9',
    darkHex: '#3B82F6',
  },
  {
    id: 'cherry-green',
    labelKey: 'display.preset.cherryGreen',
    lightHex: '#00B96B',
    darkHex: '#00B96B',
  },
  {
    id: 'graphite',
    labelKey: 'onboarding.accentGraphite',
    lightHex: '#1F1F1F',
    darkHex: '#E5E5E5',
  },
  {
    id: 'claude-amber',
    labelKey: 'display.preset.claudeAmber',
    lightHex: '#b8502f',
    darkHex: '#e07b58',
  },
  {
    id: 'violet',
    labelKey: 'display.preset.violet',
    lightHex: '#7C3AED',
    darkHex: '#8B5CF6',
  },
  {
    id: 'cherry-crimson',
    labelKey: 'display.preset.cherryCrimson',
    lightHex: '#E11D48',
    darkHex: '#F43F5E',
  },
];

const LOCAL_RUNTIMES: readonly LocalModelRuntime[] = ['ollama', 'lmstudio'];

type TranslateFn = (key: I18nKey, vars?: I18nVars) => string;

function validateSafeBaseUrl(rawUrl: string, t: TranslateFn): string | null {
  const normalized = normalizeBaseUrl(rawUrl);
  if (!normalized) {
    return t('onboarding.errBaseUrlEmpty');
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return t('onboarding.errBaseUrlInvalid');
  }
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    return t('onboarding.errBaseUrlScheme');
  }
  return null;
}

function deriveProviderNameFromUrl(rawUrl: string, t: TranslateFn): string {
  try {
    const host = new URL(normalizeBaseUrl(rawUrl)).hostname;
    return host || t('onboarding.customRelayFallbackName');
  } catch {
    return t('onboarding.customRelayFallbackName');
  }
}

/**
 * 按模型模态自动为新接入的服务商分配默认对话、默认生图与默认生视频模型。
 */
function assignDefaultModelsByModality(
  providerId: `custom:${string}`,
  protocol: CustomProviderProtocol,
  allModels: readonly string[],
  preferredChatOverride?: string | null,
): { chatModel: string; imageModel: string | null; videoModel: string | null } {
  const settings = useSettingsStore.getState();
  const chatCandidates = allModels.filter((id) => inferModelModality(id) === 'chat');
  const chatModel =
    (preferredChatOverride && chatCandidates.includes(preferredChatOverride)
      ? preferredChatOverride
      : pickBestProbeModels(chatCandidates, protocol, 1)[0]) ||
    chatCandidates[0] ||
    allModels[0]!;
  const imageModel =
    allModels.find((id) => inferModelModality(id) === 'image') ?? null;
  const videoModel =
    allModels.find((id) => inferModelModality(id) === 'video') ?? null;

  settings.setDefaultModel(makeCustomModelId(providerId, chatModel));
  if (imageModel) {
    settings.setDefaultImageModel(imageModel);
  }
  if (videoModel) {
    settings.setDefaultVideoModel(videoModel);
  }
  return { chatModel, imageModel, videoModel };
}

export function OnboardingWizard({
  onComplete,
  onSkip,
  onRestoreFromBackup,
}: OnboardingWizardProps) {
  const { resolvedLocale, t, setLocale } = useI18n();
  const createProvider = useCustomProvidersStore((s) => s.createProvider);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const saveOfficialKey = useProviderKeysStore((s) => s.saveKey);
  const createWorkspace = useWorkspacesStore((s) => s.createWorkspace);

  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const themePreset = useSettingsStore((s) => s.themePreset);
  const setThemePreset = useSettingsStore((s) => s.setThemePreset);
  const setOnboardingCompleted = useSettingsStore((s) => s.setOnboardingCompleted);

  const [step, setStep] = useState<1 | 2>(1);
  const [connectMode, setConnectMode] = useState<ConnectMode>('relay');
  const [connectionSummary, setConnectionSummary] =
    useState<ConnectionSummary | null>(null);

  // ── Step 1A: Relay / Share Code State ─────────────────────────────────────
  const relayKeyInputRef = useRef<HTMLInputElement | null>(null);
  const orderedPresets = useMemo(() => {
    const byId = new Map<string, QuickProviderPreset>(
      QUICK_PROVIDER_PRESETS.map((p) => [p.id, p]),
    );
    return RELAY_PRESET_ORDER.map((id) => byId.get(id)).filter(
      (p): p is QuickProviderPreset => Boolean(p),
    );
  }, []);

  const [selectedPresetId, setSelectedPresetId] = useState<string>('newapi');
  const [shareCodeInput, setShareCodeInput] = useState('');
  const [shareFeedback, setShareFeedback] = useState<{
    kind: 'idle' | 'ok' | 'error';
    message: string;
  }>({ kind: 'idle', message: '' });
  const [relayName, setRelayName] = useState(() => t('onboarding.preset.newapi'));
  const [relayProtocol, setRelayProtocol] =
    useState<CustomProviderProtocol>('openai-compatible');
  const [relayStreamMode, setRelayStreamMode] =
    useState<CustomProviderStreamMode>('auto');
  const [relayBaseUrl, setRelayBaseUrl] = useState('');
  const [relayApiKey, setRelayApiKey] = useState('');
  const [showRelayKey, setShowRelayKey] = useState(false);
  const [relayTemplateModels, setRelayTemplateModels] = useState<string[]>([]);
  const [relaySelectedModel, setRelaySelectedModel] = useState<string | null>(null);
  const [relaySupportsThinking, setRelaySupportsThinking] = useState(true);
  const [relaySupportsTools, setRelaySupportsTools] = useState(true);
  const [relayConnecting, setRelayConnecting] = useState(false);
  const [relayError, setRelayError] = useState<string | null>(null);

  // ── Step 1B: Official Platform State ──────────────────────────────────────
  const [officialProvider, setOfficialProvider] =
    useState<StaticProviderId>('deepseek');
  const [officialApiKey, setOfficialApiKey] = useState('');
  const [showOfficialKey, setShowOfficialKey] = useState(false);
  const [officialSaving, setOfficialSaving] = useState(false);
  const [officialError, setOfficialError] = useState<string | null>(null);

  // ── Step 1C: Local Ollama / LM Studio State ───────────────────────────────
  const [localDiscoveries, setLocalDiscoveries] = useState<LocalModelDiscovery[]>([]);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [activatingRuntime, setActivatingRuntime] =
    useState<LocalModelRuntime | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // ── Step 2: Workspace Binding State ───────────────────────────────────────
  const [pickingWorkspace, setPickingWorkspace] = useState(false);
  const [boundWorkspace, setBoundWorkspace] = useState<{
    name: string;
    rootPath: string;
  } | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const scanLocal = useCallback(async () => {
    setScanningLocal(true);
    setLocalError(null);
    try {
      const results = await discoverLocalModels();
      setLocalDiscoveries(Array.isArray(results) ? results : []);
    } catch (err) {
      setLocalDiscoveries([]);
      setLocalError(
        err instanceof Error ? err.message : t('onboarding.errScanLocal'),
      );
    } finally {
      setScanningLocal(false);
    }
  }, [t]);

  useEffect(() => {
    if (connectMode === 'local') {
      void scanLocal();
    }
  }, [connectMode, scanLocal]);

  const getPresetDisplayName = (preset: QuickProviderPreset): string => {
    const key = RELAY_PRESET_LABEL_KEYS[preset.id];
    return key ? t(key) : preset.name;
  };

  const applyRelayPreset = (preset: QuickProviderPreset) => {
    setSelectedPresetId(preset.id);
    setRelayName(preset.id === 'custom' ? '' : getPresetDisplayName(preset));
    setRelayProtocol(preset.protocol);
    setRelayStreamMode('auto');
    // NewAPI / OneAPI 示例占位域名留空让用户输入真实中转站地址，其余官方网关自动预填
    setRelayBaseUrl(preset.id === 'newapi' ? '' : preset.baseUrl);
    setRelayTemplateModels(preset.defaultModels);
    setRelaySelectedModel(preset.defaultModels[0] ?? null);
    setRelaySupportsThinking(preset.supportsThinking);
    setRelaySupportsTools(preset.supportsTools);
    setShareFeedback({ kind: 'idle', message: '' });
    setRelayError(null);
  };

  const applyShareCode = (rawInput?: string) => {
    const candidate = (rawInput ?? shareCodeInput).trim();
    try {
      const decoded = decodeProviderShareCode(candidate);
      setSelectedPresetId('share-code');
      setRelayName(decoded.name);
      setRelayProtocol(decoded.protocol);
      setRelayStreamMode(decoded.streamMode);
      setRelayBaseUrl(decoded.baseUrl);
      setRelayTemplateModels(decoded.modelIds);
      setRelaySelectedModel(decoded.selectedModelId);
      setRelaySupportsThinking(decoded.supportsThinking);
      setRelaySupportsTools(decoded.supportsTools);
      setRelayError(null);
      setShareFeedback({
        kind: 'ok',
        message: t('onboarding.shareCodeFilled', {
          name: decoded.name,
          count: decoded.modelIds.length,
        }),
      });
      window.setTimeout(() => relayKeyInputRef.current?.focus(), 0);
    } catch (err) {
      setShareFeedback({
        kind: 'error',
        message:
          err instanceof Error ? err.message : t('onboarding.shareCodeInvalid'),
      });
    }
  };

  const handleRelayConnect = async () => {
    setRelayError(null);
    const urlError = validateSafeBaseUrl(relayBaseUrl, t);
    if (urlError) {
      setRelayError(urlError);
      return;
    }

    const normalizedUrl = normalizeBaseUrl(relayBaseUrl);
    const isLocal = LOCAL_LOOPBACK_RE.test(normalizedUrl);
    const effectiveKey = relayApiKey.trim() || (isLocal ? 'local' : '');
    if (!effectiveKey) {
      setRelayError(t('onboarding.errKeyRequired'));
      relayKeyInputRef.current?.focus();
      return;
    }

    setRelayConnecting(true);
    try {
      let discoveredModels: string[] = [];
      let listError: unknown = null;

      try {
        const fetched = await listCustomProviderModels({
          protocol: relayProtocol,
          baseUrl: normalizedUrl,
          apiKey: effectiveKey,
        });
        discoveredModels = Array.from(
          new Set(fetched.map((id) => id.trim()).filter(Boolean)),
        );
      } catch (err) {
        listError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (AUTH_ERROR_RE.test(msg)) {
          throw err;
        }
      }

      // 若网关未实现 /v1/models，尝试使用模板或协议默认模型做端到端对话探测
      if (discoveredModels.length === 0) {
        const fallbackCandidates =
          relayTemplateModels.length > 0
            ? relayTemplateModels
            : [defaultFallbackModelForProtocol(relayProtocol)];
        const probeModel =
          pickBestProbeModels(fallbackCandidates, relayProtocol, 1)[0] ??
          fallbackCandidates[0]!;
        try {
          await testCustomProviderChat({
            protocol: relayProtocol,
            streamMode: relayStreamMode,
            baseUrl: normalizedUrl,
            apiKey: effectiveKey,
            model: probeModel,
          });
          discoveredModels = fallbackCandidates;
        } catch (chatErr) {
          throw listError instanceof Error ? listError : chatErr;
        }
      }

      const syncedBase = selectAutoSyncModels(discoveredModels, relayProtocol);
      const imageCandidate =
        discoveredModels.find((id) => inferModelModality(id) === 'image') ?? null;
      const videoCandidate =
        discoveredModels.find((id) => inferModelModality(id) === 'video') ?? null;
      const chatCandidates = discoveredModels.filter(
        (id) => inferModelModality(id) === 'chat',
      );
      const preferredChat =
        (relaySelectedModel && chatCandidates.includes(relaySelectedModel)
          ? relaySelectedModel
          : pickBestProbeModels(chatCandidates, relayProtocol, 1)[0]) ||
        chatCandidates[0] ||
        syncedBase[0]!;

      const finalModelIds = Array.from(
        new Set(
          [
            preferredChat,
            ...(imageCandidate ? [imageCandidate] : []),
            ...(videoCandidate ? [videoCandidate] : []),
            ...syncedBase,
          ].filter(Boolean),
        ),
      );

      const resolvedName =
        relayName.trim() || deriveProviderNameFromUrl(normalizedUrl, t);
      const created = await createProvider({
        name: resolvedName,
        protocol: relayProtocol,
        baseUrl: normalizedUrl,
        modelIds: finalModelIds,
        selectedModelId: preferredChat,
        supportsThinking: relaySupportsThinking,
        supportsTools: relaySupportsTools,
        streamMode: relayStreamMode,
      });

      if (relayApiKey.trim()) {
        await setApiKey(created.id, relayApiKey.trim());
      }

      const assigned = assignDefaultModelsByModality(
        created.id,
        created.protocol,
        discoveredModels,
        preferredChat,
      );

      setConnectionSummary({
        providerName: created.name,
        chatModel: assigned.chatModel,
        imageModel: assigned.imageModel,
        videoModel: assigned.videoModel,
        totalModels: discoveredModels.length,
      });
      setStep(2);
    } catch (err) {
      setRelayError(
        err instanceof Error ? err.message : t('onboarding.errConnectFailed'),
      );
    } finally {
      setRelayConnecting(false);
    }
  };

  const handleOfficialSave = async () => {
    setOfficialError(null);
    const trimmed = officialApiKey.trim();
    if (!trimmed) {
      setOfficialError(t('onboarding.errOfficialKeyEmpty'));
      return;
    }

    setOfficialSaving(true);
    try {
      await saveOfficialKey(officialProvider, trimmed);
      const firstModel = getFirstModelForProvider(officialProvider);
      if (firstModel) {
        useSettingsStore.getState().setDefaultModel(firstModel.id);
      }
      setConnectionSummary({
        providerName: BUILTIN_PROVIDER_META[officialProvider].label,
        chatModel: firstModel?.label ?? firstModel?.id ?? officialProvider,
        imageModel: null,
        videoModel: null,
        totalModels: 1,
      });
      setStep(2);
    } catch (err) {
      setOfficialError(
        err instanceof Error ? err.message : t('onboarding.errOfficialKeySave'),
      );
    } finally {
      setOfficialSaving(false);
    }
  };

  const handleEnableLocalRuntime = async (discovery: LocalModelDiscovery) => {
    setLocalError(null);
    setActivatingRuntime(discovery.runtime);
    try {
      const normalized = normalizeBaseUrl(discovery.baseUrl);
      const existing = customProviders.find(
        (p) => normalizeBaseUrl(p.baseUrl) === normalized,
      );
      const models = Array.from(
        new Set(discovery.models.map((id) => id.trim()).filter(Boolean)),
      );
      const effectiveModels = models.length > 0 ? models : ['llama3.2'];
      const meta = LOCAL_RUNTIME_META[discovery.runtime];

      const targetProvider =
        existing ??
        (await createProvider({
          name: t('onboarding.localServiceName', { runtime: meta.label }),
          protocol: 'openai-compatible',
          baseUrl: discovery.baseUrl,
          modelIds: effectiveModels,
          selectedModelId: effectiveModels[0]!,
          supportsThinking: false,
          supportsTools: true,
          streamMode: 'auto',
        }));

      const assigned = assignDefaultModelsByModality(
        targetProvider.id,
        targetProvider.protocol,
        effectiveModels,
        targetProvider.selectedModelId,
      );

      setConnectionSummary({
        providerName: targetProvider.name,
        chatModel: assigned.chatModel,
        imageModel: assigned.imageModel,
        videoModel: assigned.videoModel,
        totalModels: effectiveModels.length,
      });
      setStep(2);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : t('onboarding.errEnableLocal'),
      );
    } finally {
      setActivatingRuntime(null);
    }
  };

  const handlePickWorkspace = async () => {
    setWorkspaceError(null);
    setPickingWorkspace(true);
    try {
      const picked = await pickLocalDirectory(t('onboarding.pickDirectoryTitle'));
      if (!picked) return;
      const created = await createWorkspace({
        name: picked.name,
        rootPath: picked.rootPath,
      });
      setBoundWorkspace({ name: created.name, rootPath: created.rootPath });
    } catch (err) {
      setWorkspaceError(
        err instanceof Error ? err.message : t('onboarding.errBindWorkspace'),
      );
    } finally {
      setPickingWorkspace(false);
    }
  };

  const handleSkipNow = () => {
    setOnboardingCompleted(true);
    onSkip();
  };

  const handleFinishWizard = () => {
    setOnboardingCompleted(true);
    onComplete();
  };

  const localByRuntime = useMemo(() => {
    const map = new Map<LocalModelRuntime, LocalModelDiscovery>();
    for (const item of localDiscoveries) {
      map.set(item.runtime, item);
    }
    return map;
  }, [localDiscoveries]);

  const officialMeta = BUILTIN_PROVIDER_META[officialProvider];

  return (
    <div
      data-testid="onboarding-wizard"
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-background/98 text-foreground backdrop-blur-xs"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-5 py-8 sm:px-8">
        {/* Top Brand & Stepper */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-border bg-card shadow-2xs dark:border-white/12 dark:bg-neutral-900">
              <img
                src={BRAND_ICON_SRC}
                alt="Claw"
                className="size-7 select-none"
                draggable={false}
              />
            </div>
            <div>
              <h1 className="text-lg font-semibold tracking-tight text-foreground">
                {t('onboarding.welcome')}
              </h1>
              <p className="text-xs text-muted-foreground">
                {step === 1
                  ? t('onboarding.step1Subtitle')
                  : t('onboarding.step2Subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label={t('display.languageTitle')}
              data-testid="onboarding-locale-toggle"
              className="inline-flex items-center rounded-full border bg-card p-0.5 text-[11px] font-medium shadow-2xs"
            >
              <button
                type="button"
                aria-pressed={resolvedLocale === 'zh-CN'}
                onClick={() => setLocale('zh-CN')}
                className={cn(
                  'claw-press rounded-full px-2 py-0.5 transition-colors',
                  resolvedLocale === 'zh-CN'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                中
              </button>
              <button
                type="button"
                aria-pressed={resolvedLocale === 'en-US'}
                onClick={() => setLocale('en-US')}
                className={cn(
                  'claw-press rounded-full px-2 py-0.5 transition-colors',
                  resolvedLocale === 'en-US'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                EN
              </button>
            </div>

            <nav
              aria-label={t('onboarding.stepsNavAria')}
              className="flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs shadow-2xs"
            >
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 font-medium',
                  step === 1
                    ? 'text-primary'
                    : 'text-emerald-600 dark:text-emerald-400',
                )}
              >
                {step > 1 ? (
                  <CheckCircle2Icon className="size-3.5" />
                ) : (
                  <span className="flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
                    1
                  </span>
                )}
                {t('onboarding.step1Label')}
              </span>
              <span className="text-muted-foreground/50">/</span>
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 font-medium',
                  step === 2 ? 'text-primary' : 'text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'flex size-4 items-center justify-center rounded-full text-[10px] font-bold',
                    step === 2
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground',
                  )}
                >
                  2
                </span>
                {t('onboarding.step2Label')}
              </span>
            </nav>
          </div>
        </header>

        {/* Main Card */}
        <div className="rounded-2xl border bg-card p-5 shadow-sm sm:p-6">
          {step === 1 ? (
            <div className="space-y-5">
              {/* 3 Connection Mode Cards */}
              <div
                role="tablist"
                aria-label={t('onboarding.modeListAria')}
                className="grid gap-2.5 sm:grid-cols-3"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={connectMode === 'relay'}
                  onClick={() => setConnectMode('relay')}
                  className={cn(
                    'claw-press relative flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-all',
                    connectMode === 'relay'
                      ? 'border-primary bg-primary/6 shadow-2xs ring-1 ring-primary/20'
                      : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="flex size-7 items-center justify-center rounded-lg bg-primary/12 text-primary">
                      <SparklesIcon className="size-4" />
                    </span>
                    <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      {t('onboarding.recommended')}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-foreground">
                    {t('onboarding.tabRelayTitle')}
                  </div>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {t('onboarding.tabRelayDesc')}
                  </p>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={connectMode === 'official'}
                  onClick={() => setConnectMode('official')}
                  className={cn(
                    'claw-press relative flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-all',
                    connectMode === 'official'
                      ? 'border-primary bg-primary/6 shadow-2xs ring-1 ring-primary/20'
                      : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                  )}
                >
                  <span className="flex size-7 items-center justify-center rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400">
                    <KeyRoundIcon className="size-4" />
                  </span>
                  <div className="text-xs font-semibold text-foreground">
                    {t('onboarding.tabOfficialTitle')}
                  </div>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {t('onboarding.tabOfficialDesc')}
                  </p>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={connectMode === 'local'}
                  onClick={() => setConnectMode('local')}
                  className={cn(
                    'claw-press relative flex flex-col items-start gap-1.5 rounded-xl border p-3.5 text-left transition-all',
                    connectMode === 'local'
                      ? 'border-primary bg-primary/6 shadow-2xs ring-1 ring-primary/20'
                      : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                  )}
                >
                  <span className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                    <CpuIcon className="size-4" />
                  </span>
                  <div className="text-xs font-semibold text-foreground">
                    {t('onboarding.tabLocalTitle')}
                  </div>
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    {t('onboarding.tabLocalDesc')}
                  </p>
                </button>
              </div>

              {/* Panel 1A: Relay / Share Code */}
              {connectMode === 'relay' && (
                <div className="space-y-4">
                  {/* Share code box */}
                  <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/4 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label
                        htmlFor="onboarding-share-code"
                        className="flex items-center gap-1.5 text-xs font-semibold"
                      >
                        <Share2Icon className="size-3.5 text-primary" />
                        {t('onboarding.shareCodeLabel')}
                      </Label>
                      <span className="text-[10px] text-muted-foreground">
                        claw-provider://v1/...
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        id="onboarding-share-code"
                        value={shareCodeInput}
                        placeholder={t('onboarding.shareCodePlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        className="h-8 bg-background font-mono text-xs"
                        onChange={(e) => {
                          const next = e.target.value;
                          setShareCodeInput(next);
                          if (shareFeedback.kind !== 'idle') {
                            setShareFeedback({ kind: 'idle', message: '' });
                          }
                          if (isProviderShareCode(next) && next.trim().length > 24) {
                            applyShareCode(next);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            applyShareCode();
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0 whitespace-nowrap text-xs"
                        disabled={!shareCodeInput.trim()}
                        onClick={() => applyShareCode()}
                      >
                        {t('onboarding.parseFill')}
                      </Button>
                    </div>
                    {shareFeedback.kind !== 'idle' && (
                      <p
                        role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
                        className={cn(
                          'text-[11px]',
                          shareFeedback.kind === 'ok'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-destructive',
                        )}
                      >
                        {shareFeedback.message}
                      </p>
                    )}
                  </div>

                  {/* Quick presets */}
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      {t('onboarding.presetsLabel')}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {orderedPresets.map((preset) => {
                        const active = selectedPresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => applyRelayPreset(preset)}
                            className={cn(
                              'claw-press rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                              active
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border bg-background text-foreground/85 hover:border-primary/40 hover:bg-muted/40',
                            )}
                          >
                            {getPresetDisplayName(preset)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Relay form */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="onboarding-relay-name" className="text-xs">
                        {t('onboarding.providerNameLabel')}
                      </Label>
                      <Input
                        id="onboarding-relay-name"
                        value={relayName}
                        placeholder={t('onboarding.providerNamePlaceholder')}
                        autoComplete="off"
                        className="h-9 text-xs"
                        onChange={(e) => setRelayName(e.target.value)}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs">
                        {t('onboarding.protocolLabel')}
                      </Label>
                      <Select
                        value={relayProtocol}
                        onValueChange={(v) =>
                          setRelayProtocol(v as CustomProviderProtocol)
                        }
                      >
                        <SelectTrigger
                          aria-label={t('onboarding.protocolLabel')}
                          className="h-9 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(
                            Object.keys(PROTOCOL_KEYS) as CustomProviderProtocol[]
                          ).map((key) => (
                            <SelectItem key={key} value={key}>
                              {t(PROTOCOL_KEYS[key])}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="onboarding-relay-url" className="text-xs">
                        {t('onboarding.baseUrlLabel')}
                      </Label>
                      <Input
                        id="onboarding-relay-url"
                        value={relayBaseUrl}
                        placeholder="https://api.example.com/v1"
                        autoComplete="off"
                        spellCheck={false}
                        className="h-9 font-mono text-xs"
                        onChange={(e) => {
                          setRelayBaseUrl(e.target.value);
                          setRelayError(null);
                        }}
                      />
                    </div>

                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="onboarding-relay-key" className="text-xs">
                        {t('onboarding.apiKeyLabel')}
                      </Label>
                      <div className="relative">
                        <Input
                          ref={relayKeyInputRef}
                          id="onboarding-relay-key"
                          type={showRelayKey ? 'text' : 'password'}
                          value={relayApiKey}
                          placeholder="sk-..."
                          autoComplete="off"
                          spellCheck={false}
                          className="h-9 pr-9 font-mono text-xs"
                          onChange={(e) => {
                            setRelayApiKey(e.target.value);
                            setRelayError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !relayConnecting) {
                              e.preventDefault();
                              void handleRelayConnect();
                            }
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t(
                            showRelayKey
                              ? 'onboarding.hideKey'
                              : 'onboarding.showKey',
                          )}
                          className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                          onClick={() => setShowRelayKey((prev) => !prev)}
                        >
                          {showRelayKey ? (
                            <EyeOffIcon className="size-3.5" />
                          ) : (
                            <EyeIcon className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {relayError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                      <span className="break-all">{relayError}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      disabled={relayConnecting}
                      onClick={() => void handleRelayConnect()}
                    >
                      {relayConnecting ? (
                        <Spinner size="sm" />
                      ) : (
                        <PlayIcon className="size-3.5" />
                      )}
                      {t('onboarding.testAndFetch')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Panel 1B: Official Platform Direct */}
              {connectMode === 'official' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {ALL_PROVIDER_IDS.map((pid) => {
                      const meta = BUILTIN_PROVIDER_META[pid];
                      const selected = officialProvider === pid;
                      return (
                        <button
                          key={pid}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            setOfficialProvider(pid);
                            setOfficialError(null);
                          }}
                          className={cn(
                            'claw-press flex items-center gap-2.5 rounded-xl border p-3 text-left transition-colors',
                            selected
                              ? 'border-primary bg-primary/8 ring-1 ring-primary/20'
                              : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                          )}
                        >
                          <span
                            className={cn(
                              'flex size-7 shrink-0 items-center justify-center rounded-lg border text-xs font-bold',
                              meta.accentBg,
                              meta.accentText,
                              meta.accentBorder,
                            )}
                          >
                            {meta.monogram}
                          </span>
                          <span className="min-w-0 truncate text-xs font-semibold">
                            {meta.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-3 rounded-xl border bg-surface-subtle/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          {t('onboarding.officialDirectTitle', {
                            provider: officialMeta.label,
                          })}
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {t(PROVIDER_DESC_KEYS[officialProvider])}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 shrink-0 gap-1 text-xs"
                        onClick={() =>
                          void openExternalUrl(
                            OFFICIAL_KEY_CONSOLE_URLS[officialProvider],
                          )
                        }
                      >
                        {t('onboarding.getKeyConsole')}
                        <ExternalLinkIcon className="size-3" />
                      </Button>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="onboarding-official-key" className="text-xs">
                        {t('onboarding.officialKeyLabel', {
                          provider: officialMeta.label,
                        })}
                      </Label>
                      <div className="relative">
                        <Input
                          id="onboarding-official-key"
                          type={showOfficialKey ? 'text' : 'password'}
                          value={officialApiKey}
                          placeholder={`${officialMeta.keyPrefixHint}...`}
                          autoComplete="off"
                          spellCheck={false}
                          className="h-9 bg-background pr-9 font-mono text-xs"
                          onChange={(e) => {
                            setOfficialApiKey(e.target.value);
                            setOfficialError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !officialSaving) {
                              e.preventDefault();
                              void handleOfficialSave();
                            }
                          }}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t(
                            showOfficialKey
                              ? 'onboarding.hideKey'
                              : 'onboarding.showKey',
                          )}
                          className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                          onClick={() => setShowOfficialKey((prev) => !prev)}
                        >
                          {showOfficialKey ? (
                            <EyeOffIcon className="size-3.5" />
                          ) : (
                            <EyeIcon className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>
                  </div>

                  {officialError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                      <span>{officialError}</span>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      disabled={officialSaving}
                      onClick={() => void handleOfficialSave()}
                    >
                      {officialSaving ? (
                        <Spinner size="sm" />
                      ) : (
                        <ArrowRightIcon className="size-3.5" />
                      )}
                      {t('onboarding.saveKeyContinue')}
                    </Button>
                  </div>
                </div>
              )}

              {/* Panel 1C: Local Ollama / LM Studio */}
              {connectMode === 'local' && (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      {t('onboarding.localHint')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 shrink-0 gap-1.5 text-xs"
                      disabled={scanningLocal}
                      onClick={() => void scanLocal()}
                    >
                      <RefreshCwIcon
                        className={cn('size-3', scanningLocal && 'animate-spin')}
                      />
                      {t('onboarding.rescan')}
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    {LOCAL_RUNTIMES.map((runtime) => {
                      const meta = LOCAL_RUNTIME_META[runtime];
                      const discovery = localByRuntime.get(runtime);
                      const isAvailable = Boolean(
                        discovery?.available && discovery.models.length > 0,
                      );
                      return (
                        <div
                          key={runtime}
                          data-testid={`onboarding-local-${runtime}`}
                          className="flex flex-col justify-between gap-3 rounded-xl border bg-background p-4"
                        >
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span
                                  className={cn(
                                    'flex size-7 items-center justify-center rounded-lg border text-[11px] font-bold',
                                    meta.accentBg,
                                    meta.accentText,
                                    meta.accentBorder,
                                  )}
                                >
                                  {meta.monogram}
                                </span>
                                <span className="text-xs font-semibold">
                                  {meta.label}
                                </span>
                              </div>
                              {scanningLocal ? (
                                <span className="text-[11px] text-muted-foreground">
                                  {t('onboarding.scanning')}
                                </span>
                              ) : isAvailable ? (
                                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                                  {t('onboarding.foundModels', {
                                    count: discovery?.models.length ?? 0,
                                  })}
                                </span>
                              ) : (
                                <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                  {t('onboarding.notRunning')}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {t(LOCAL_DESC_KEYS[runtime])}
                            </p>
                            {isAvailable && discovery && (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {discovery.models.slice(0, 4).map((m) => (
                                  <code
                                    key={m}
                                    className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground"
                                  >
                                    {m}
                                  </code>
                                ))}
                                {discovery.models.length > 4 && (
                                  <span className="text-[10px] text-muted-foreground">
                                    +{discovery.models.length - 4}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {isAvailable && discovery ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={activatingRuntime !== null}
                              onClick={() => void handleEnableLocalRuntime(discovery)}
                            >
                              {activatingRuntime === runtime ? (
                                <Spinner size="sm" />
                              ) : (
                                <ServerIcon className="size-3.5" />
                              )}
                              {t('onboarding.enableLocalChat', {
                                runtime: meta.label,
                              })}
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void openExternalUrl(meta.docsUrl)}
                            >
                              {t('onboarding.downloadRuntime', {
                                runtime: meta.label,
                              })}
                              <ExternalLinkIcon className="size-3" />
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {localError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                    >
                      <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                      <span>{localError}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Step 1 Footer Quick Links */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setOnboardingCompleted(true);
                    onRestoreFromBackup();
                  }}
                >
                  <DatabaseIcon className="size-3.5" />
                  {t('onboarding.restoreFromBackup')}
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-muted-foreground hover:text-foreground"
                  onClick={handleSkipNow}
                >
                  {t('onboarding.skipForNow')}
                </Button>
              </div>
            </div>
          ) : (
            /* ── Step 2: Personalize Workbench ───────────────────────────── */
            <div className="space-y-5">
              {connectionSummary && (
                <div
                  role="status"
                  data-testid="onboarding-connected-summary"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <CheckCircle2Icon className="size-4 shrink-0" />
                    <span className="font-semibold">
                      {t('onboarding.connectedPrefix', {
                        provider: connectionSummary.providerName,
                      })}
                    </span>
                    <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                      {t('onboarding.summaryChat', {
                        model: connectionSummary.chatModel,
                      })}
                    </span>
                    {connectionSummary.imageModel && (
                      <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                        {t('onboarding.summaryImage', {
                          model: connectionSummary.imageModel,
                        })}
                      </span>
                    )}
                    {connectionSummary.videoModel && (
                      <span className="rounded bg-background/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                        {t('onboarding.summaryVideo', {
                          model: connectionSummary.videoModel,
                        })}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Workspace Binding */}
              <section className="space-y-2.5 rounded-xl border bg-surface-subtle/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <FolderOpenIcon className="size-4 text-primary" />
                      {t('onboarding.workspaceTitle')}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t('onboarding.workspaceDesc')}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pickingWorkspace}
                    onClick={() => void handlePickWorkspace()}
                  >
                    {pickingWorkspace ? (
                      <Spinner size="sm" />
                    ) : (
                      <FolderOpenIcon className="size-3.5" />
                    )}
                    {boundWorkspace
                      ? t('onboarding.changeDir')
                      : t('onboarding.pickDir')}
                  </Button>
                </div>

                {boundWorkspace && (
                  <div
                    role="status"
                    data-testid="onboarding-bound-workspace"
                    className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                  >
                    <CheckCircle2Icon className="size-3.5 shrink-0" />
                    <span className="font-medium">{boundWorkspace.name}</span>
                    <code className="truncate font-mono text-[11px] text-muted-foreground">
                      {boundWorkspace.rootPath}
                    </code>
                  </div>
                )}

                {workspaceError && (
                  <p role="alert" className="text-xs text-destructive">
                    {workspaceError}
                  </p>
                )}
              </section>

              {/* Light / Dark Appearance */}
              <section className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <MonitorIcon className="size-4 text-primary" />
                  {t('onboarding.appearanceTitle')}
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {THEME_OPTIONS.map((option) => {
                    const Icon = option.icon;
                    const selected = theme === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setTheme(option.id)}
                        className={cn(
                          'claw-press flex items-center gap-2.5 rounded-xl border p-3 text-left transition-all',
                          selected
                            ? 'border-primary bg-primary/8 ring-1 ring-primary/20'
                            : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                        )}
                      >
                        <Icon
                          className={cn(
                            'size-4 shrink-0',
                            selected ? 'text-primary' : 'text-muted-foreground',
                          )}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-foreground">
                            {t(option.labelKey)}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">
                            {t(option.subtitleKey)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Accent Presets */}
              <section className="space-y-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <PaletteIcon className="size-4 text-primary" />
                  {t('onboarding.accentTitle')}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {ACCENT_PRESETS.map((preset) => {
                    const selected = themePreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setThemePreset(preset.id)}
                        className={cn(
                          'claw-press flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-all',
                          selected
                            ? 'border-primary bg-primary/8 ring-1 ring-primary/20'
                            : 'border-border bg-background hover:border-primary/40 hover:bg-muted/35',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="size-4 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                          style={{
                            background:
                              preset.lightHex === preset.darkHex
                                ? preset.lightHex
                                : `linear-gradient(135deg, ${preset.lightHex} 50%, ${preset.darkHex} 50%)`,
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate text-xs font-medium">
                          {t(preset.labelKey)}
                        </span>
                        {selected && (
                          <CheckCircle2Icon className="size-3.5 shrink-0 text-primary" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Step 2 Footer */}
              <div className="flex items-center justify-between gap-3 border-t pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStep(1)}
                >
                  <ArrowLeftIcon className="size-3.5" />
                  {t('onboarding.prevStep')}
                </Button>

                <Button type="button" onClick={handleFinishWizard}>
                  {t('onboarding.startUsingClaw')}
                  <ArrowRightIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
