import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

import {
  ALL_MODELS,
  DEFAULT_MODEL_ID,
  getProviderOfModel,
  isCustomModelId,
  isCustomProviderId,
  migrateLegacyModelId,
  parseCustomModelId,
  type ModelInfo,
} from '@/types/providers';
import { DEFAULT_THINKING_BUDGET } from '@/types/claude';
import { resolveLocale } from '@/lib/i18n';
import { useModelsStore } from '@/stores/models';
import { useToolsStore } from '@/stores/tools';
import type {
  AppLocale,
  ApprovalMode,
  CloudSyncProvider,
  FontSizeScale,
  MessageDensity,
  NetworkProxyMode,
  SendShortcutMode,
  ThemePreset,
  VoiceTtsEngine,
  WebSearchEngine,
} from '@/types/workstation';

export type Theme = 'light' | 'dark' | 'system';

export const DEFAULT_THEME_PRESET: ThemePreset = 'cobalt-blue';
export const CUSTOM_CSS_STYLE_ID = 'claw-custom-css';
export const DEFAULT_NETWORK_NO_PROXY = 'localhost,127.0.0.1,korealu.top';
export const DEFAULT_VOICE_TTS_MODEL = 'tts-1';
export const DEFAULT_VOICE_TTS_VOICE = 'alloy';
export const DEFAULT_CLOUD_SYNC_PATH = 'claw-sync/snapshot.json';

export interface DisplayPreferences {
  theme?: Theme;
  themePreset?: ThemePreset;
  customCss?: string;
  locale?: AppLocale;
  fontSize: FontSizeScale;
  messageDensity: MessageDensity;
}

export interface CloudSyncSettingsPatch {
  cloudSyncEnabled: boolean;
  cloudSyncProvider: CloudSyncProvider;
  cloudSyncEndpoint: string;
  cloudSyncBucket: string;
  cloudSyncRegion: string;
  cloudSyncPath: string;
  cloudSyncUsername: string;
  cloudSyncAutoIntervalMins: number;
  cloudSyncEncryptEnabled: boolean;
  cloudSyncIncludeApiKeys: boolean;
  cloudSyncLastSyncedAt: number | null;
  cloudSyncLastStatus: string | null;
}

export interface SettingsState {
  theme: Theme;
  themePreset: ThemePreset;
  customCss: string;
  locale: AppLocale;
  lastSeenVersion: string;
  defaultModel: string;
  defaultImageModel: string;
  defaultVideoModel: string;
  defaultThinkingEnabled: boolean;
  defaultThinkingBudget: number;
  quickModel: string;
  translationModel: string;
  defaultApprovalMode: ApprovalMode;
  disabledProviders: string[];
  providerHiddenModels: Record<string, string[]>;
  providerCustomModels: Record<string, string[]>;
  providerBaseUrlOverrides: Record<string, string>;
  webSearchProvider: WebSearchEngine;
  webSearchApiKey: string;
  webSearchBaseUrl: string;
  webSearchMaxResults: number;
  webFetchEnabled: boolean;
  fontSize: FontSizeScale;
  messageDensity: MessageDensity;
  sendShortcut: SendShortcutMode;
  closeToTray: boolean;
  onboardingCompleted: boolean;
  networkProxyMode: NetworkProxyMode;
  networkProxyUrl: string;
  networkNoProxy: string;
  voiceSttModel: string;
  voiceTtsEngine: VoiceTtsEngine;
  voiceTtsModel: string;
  voiceTtsVoice: string;
  voiceTtsSpeed: number;
  cloudSyncEnabled: boolean;
  cloudSyncProvider: CloudSyncProvider;
  cloudSyncEndpoint: string;
  cloudSyncBucket: string;
  cloudSyncRegion: string;
  cloudSyncPath: string;
  cloudSyncUsername: string;
  cloudSyncAutoIntervalMins: number;
  cloudSyncEncryptEnabled: boolean;
  cloudSyncIncludeApiKeys: boolean;
  cloudSyncLastSyncedAt: number | null;
  cloudSyncLastStatus: string | null;

  setTheme: (theme: Theme) => void;
  setThemePreset: (preset: ThemePreset) => void;
  setCustomCss: (css: string) => void;
  setLocale: (locale: AppLocale) => void;
  setLastSeenVersion: (version: string) => void;
  setDefaultModel: (model: string) => void;
  setDefaultImageModel: (model: string) => void;
  setDefaultVideoModel: (model: string) => void;
  setDefaultThinkingEnabled: (enabled: boolean) => void;
  setDefaultThinkingBudget: (budget: number) => void;
  setQuickModel: (model: string) => void;
  setTranslationModel: (model: string) => void;
  setDefaultApprovalMode: (mode: ApprovalMode) => void;
  toggleProviderEnabled: (providerId: string, enabled: boolean) => void;
  toggleProviderModel: (providerId: string, modelId: string, enabled: boolean) => void;
  addProviderCustomModel: (providerId: string, modelId: string) => void;
  removeProviderCustomModel: (providerId: string, modelId: string) => void;
  setProviderBaseUrlOverride: (providerId: string, url: string) => void;
  setWebSearchProvider: (provider: WebSearchEngine) => void;
  setWebSearchApiKey: (key: string) => void;
  setWebSearchBaseUrl: (url: string) => void;
  setWebSearchMaxResults: (count: number) => void;
  setWebFetchEnabled: (enabled: boolean) => void;
  setFontSize: (scale: FontSizeScale) => void;
  setMessageDensity: (density: MessageDensity) => void;
  setSendShortcut: (mode: SendShortcutMode) => void;
  setCloseToTray: (enabled: boolean) => void;
  setOnboardingCompleted: (done: boolean) => void;
  setNetworkProxyMode: (mode: NetworkProxyMode) => void;
  setNetworkProxyUrl: (url: string) => void;
  setNetworkNoProxy: (noProxy: string) => void;
  setVoiceSttModel: (model: string) => void;
  setVoiceTtsEngine: (engine: VoiceTtsEngine) => void;
  setVoiceTtsModel: (model: string) => void;
  setVoiceTtsVoice: (voice: string) => void;
  setVoiceTtsSpeed: (speed: number) => void;
  updateCloudSyncSettings: (patch: Partial<CloudSyncSettingsPatch>) => void;
  cleanupProviderReferences: (providerId: string, fallbackDefaultModel?: string) => void;
}

// 沿用 v2 存储 key,通过 persist version 做 v3 / v4 迁移,避免丢失已有设置。
const STORAGE_KEY = 'claw.settings.v2';
const LEGACY_KEY = 'claw.settings.v1';

export const DEFAULT_IMAGE_MODEL_ID = 'gpt-image-1';
export const DEFAULT_VIDEO_MODEL_ID = 'MiniMax-Hailuo-02';

interface Persisted {
  theme: Theme;
  themePreset: ThemePreset;
  customCss: string;
  locale: AppLocale;
  lastSeenVersion: string;
  defaultModel: string;
  defaultImageModel: string;
  defaultVideoModel: string;
  defaultThinkingEnabled: boolean;
  defaultThinkingBudget: number;
  quickModel: string;
  translationModel: string;
  defaultApprovalMode: ApprovalMode;
  disabledProviders: string[];
  providerHiddenModels: Record<string, string[]>;
  providerCustomModels: Record<string, string[]>;
  providerBaseUrlOverrides: Record<string, string>;
  webSearchProvider: WebSearchEngine;
  webSearchApiKey: string;
  webSearchBaseUrl: string;
  webSearchMaxResults: number;
  webFetchEnabled: boolean;
  fontSize: FontSizeScale;
  messageDensity: MessageDensity;
  sendShortcut: SendShortcutMode;
  closeToTray: boolean;
  onboardingCompleted: boolean;
  networkProxyMode: NetworkProxyMode;
  networkProxyUrl: string;
  networkNoProxy: string;
  voiceSttModel: string;
  voiceTtsEngine: VoiceTtsEngine;
  voiceTtsModel: string;
  voiceTtsVoice: string;
  voiceTtsSpeed: number;
  cloudSyncEnabled: boolean;
  cloudSyncProvider: CloudSyncProvider;
  cloudSyncEndpoint: string;
  cloudSyncBucket: string;
  cloudSyncRegion: string;
  cloudSyncPath: string;
  cloudSyncUsername: string;
  cloudSyncAutoIntervalMins: number;
  cloudSyncEncryptEnabled: boolean;
  cloudSyncIncludeApiKeys: boolean;
  cloudSyncLastSyncedAt: number | null;
  cloudSyncLastStatus: string | null;
}

const VALID_APPROVAL_MODES = new Set<ApprovalMode>([
  'read-only',
  'ask',
  'workspace-auto',
  'full-auto',
]);
const VALID_WEB_SEARCH_ENGINES = new Set<WebSearchEngine>([
  'duckduckgo',
  'tavily',
  'brave',
  'searxng',
]);
const VALID_FONT_SIZES = new Set<FontSizeScale>(['sm', 'md', 'lg']);
const VALID_THEME_PRESETS = new Set<ThemePreset>([
  'cherry-green',
  'cherry-crimson',
  'graphite',
  'cobalt-blue',
  'claude-amber',
  'violet',
]);
const VALID_LOCALES = new Set<AppLocale>(['system', 'zh-CN', 'en-US']);
const VALID_DENSITIES = new Set<MessageDensity>(['compact', 'comfortable']);
const VALID_SEND_SHORTCUTS = new Set<SendShortcutMode>(['enter', 'mod+enter']);
const VALID_PROXY_MODES = new Set<NetworkProxyMode>(['system', 'custom', 'direct']);
const VALID_TTS_ENGINES = new Set<VoiceTtsEngine>(['system', 'api']);
const VALID_CLOUD_SYNC_PROVIDERS = new Set<CloudSyncProvider>(['webdav', 's3']);

function clampMaxResults(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.min(20, Math.max(1, Math.round(value)));
}

function clampVoiceTtsSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.25, Math.round(value * 100) / 100));
}

function clampCloudSyncInterval(value: number): number {
  if (!Number.isFinite(value)) return 15;
  return Math.min(1440, Math.max(0, Math.round(value)));
}

function isStringArrayMap(value: unknown): value is Record<string, string[]> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringMap(value: unknown): value is Record<string, string> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isModelKnown(
  id: string,
  providerCustomModels?: Record<string, string[]>,
): boolean {
  const trimmed = id.trim();
  if (!trimmed) return false;
  if (isCustomModelId(trimmed)) return true;
  if (isCustomProviderId(trimmed)) return true;
  const migrated = migrateLegacyModelId(trimmed);
  if (ALL_MODELS.some((m) => m.id === migrated)) return true;
  if (getProviderOfModel(migrated) !== null) return true;
  if (providerCustomModels) {
    if (Object.values(providerCustomModels).some((ids) => ids.includes(trimmed))) {
      return true;
    }
  }
  // 放行已动态拉取到缓存中的模型 ID（避免 setDefaultModel 静默拒收）
  const byProvider = useModelsStore.getState().byProvider;
  for (const entry of Object.values(byProvider)) {
    if (entry?.ids?.includes(trimmed)) return true;
  }
  return false;
}

function modelBelongsToProvider(modelId: string, providerId: string): boolean {
  const trimmed = modelId.trim();
  if (!trimmed || !providerId) return false;
  if (trimmed === providerId) return true;
  const parsed = parseCustomModelId(trimmed);
  if (parsed && parsed.providerId === providerId) return true;
  return false;
}

/** v1/v2 → v3 → v4 → v5 → v6 迁移:v2 及更早版本默认切到浅色,保留已有设置并补齐代理/语音/云同步/引导/语言与版本提示默认值（永不持久化云同步密码或口令） */
function migrate(persistedState: unknown, version: number): Partial<Persisted> {
  if (!persistedState || typeof persistedState !== 'object') return {};
  const s = persistedState as Partial<Persisted>;
  const themePreset =
    s.themePreset && VALID_THEME_PRESETS.has(s.themePreset)
      ? s.themePreset
      : DEFAULT_THEME_PRESET;
  const customCss = typeof s.customCss === 'string' ? s.customCss : '';
  const defaultModel =
    typeof s.defaultModel === 'string'
      ? migrateLegacyModelId(s.defaultModel)
      : s.defaultModel;
  const quickModel =
    typeof s.quickModel === 'string'
      ? migrateLegacyModelId(s.quickModel)
      : s.quickModel;
  const translationModel =
    typeof s.translationModel === 'string'
      ? migrateLegacyModelId(s.translationModel)
      : s.translationModel;

  const v6Defaults: Partial<Persisted> = {
    locale: s.locale && VALID_LOCALES.has(s.locale) ? s.locale : 'system',
    lastSeenVersion:
      typeof s.lastSeenVersion === 'string' ? s.lastSeenVersion : '',
  };

  const v5Defaults: Partial<Persisted> = {
    onboardingCompleted:
      typeof s.onboardingCompleted === 'boolean' ? s.onboardingCompleted : false,
    networkProxyMode:
      s.networkProxyMode && VALID_PROXY_MODES.has(s.networkProxyMode)
        ? s.networkProxyMode
        : 'system',
    networkProxyUrl: typeof s.networkProxyUrl === 'string' ? s.networkProxyUrl : '',
    networkNoProxy:
      typeof s.networkNoProxy === 'string'
        ? s.networkNoProxy
        : DEFAULT_NETWORK_NO_PROXY,
    voiceSttModel: typeof s.voiceSttModel === 'string' ? s.voiceSttModel : '',
    voiceTtsEngine:
      s.voiceTtsEngine && VALID_TTS_ENGINES.has(s.voiceTtsEngine)
        ? s.voiceTtsEngine
        : 'system',
    voiceTtsModel:
      typeof s.voiceTtsModel === 'string' && s.voiceTtsModel.trim()
        ? s.voiceTtsModel
        : DEFAULT_VOICE_TTS_MODEL,
    voiceTtsVoice:
      typeof s.voiceTtsVoice === 'string' && s.voiceTtsVoice.trim()
        ? s.voiceTtsVoice
        : DEFAULT_VOICE_TTS_VOICE,
    voiceTtsSpeed:
      typeof s.voiceTtsSpeed === 'number' ? clampVoiceTtsSpeed(s.voiceTtsSpeed) : 1,
    cloudSyncEnabled:
      typeof s.cloudSyncEnabled === 'boolean' ? s.cloudSyncEnabled : false,
    cloudSyncProvider:
      s.cloudSyncProvider && VALID_CLOUD_SYNC_PROVIDERS.has(s.cloudSyncProvider)
        ? s.cloudSyncProvider
        : 'webdav',
    cloudSyncEndpoint:
      typeof s.cloudSyncEndpoint === 'string' ? s.cloudSyncEndpoint : '',
    cloudSyncBucket: typeof s.cloudSyncBucket === 'string' ? s.cloudSyncBucket : '',
    cloudSyncRegion:
      typeof s.cloudSyncRegion === 'string' && s.cloudSyncRegion.trim()
        ? s.cloudSyncRegion
        : 'auto',
    cloudSyncPath:
      typeof s.cloudSyncPath === 'string' && s.cloudSyncPath.trim()
        ? s.cloudSyncPath
        : DEFAULT_CLOUD_SYNC_PATH,
    cloudSyncUsername:
      typeof s.cloudSyncUsername === 'string' ? s.cloudSyncUsername : '',
    cloudSyncAutoIntervalMins:
      typeof s.cloudSyncAutoIntervalMins === 'number'
        ? clampCloudSyncInterval(s.cloudSyncAutoIntervalMins)
        : 15,
    cloudSyncEncryptEnabled:
      typeof s.cloudSyncEncryptEnabled === 'boolean'
        ? s.cloudSyncEncryptEnabled
        : true,
    cloudSyncIncludeApiKeys:
      typeof s.cloudSyncIncludeApiKeys === 'boolean'
        ? s.cloudSyncIncludeApiKeys
        : false,
    cloudSyncLastSyncedAt:
      typeof s.cloudSyncLastSyncedAt === 'number' ? s.cloudSyncLastSyncedAt : null,
    cloudSyncLastStatus:
      typeof s.cloudSyncLastStatus === 'string' ? s.cloudSyncLastStatus : null,
  };

  if (version < 3) {
    // v3:用户要求已有安装也默认切到浅色;仅迁移时强制 light,后续用户手动切换仍可持久化。
    return {
      ...s,
      ...v5Defaults,
      ...v6Defaults,
      defaultModel,
      quickModel,
      translationModel,
      theme: 'light',
      themePreset,
      customCss,
    };
  }
  if (version < 6) {
    return {
      ...s,
      ...v5Defaults,
      ...v6Defaults,
      defaultModel,
      quickModel,
      translationModel,
      themePreset,
      customCss,
    };
  }
  return {
    ...s,
    ...v5Defaults,
    ...v6Defaults,
    defaultModel,
    quickModel,
    translationModel,
  };
}

/** 选取一个合法的 defaultModel(自动迁移废弃 ID，persisted 值优先,fallback 到 DEFAULT_MODEL_ID) */
function resolveDefaultModel(
  persistedModel: string | undefined,
  providerCustomModels?: Record<string, string[]>,
): string {
  if (persistedModel) {
    const migrated = migrateLegacyModelId(persistedModel);
    if (isModelKnown(migrated, providerCustomModels)) {
      return migrated;
    }
  }
  return DEFAULT_MODEL_ID;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      theme: 'light',
      themePreset: DEFAULT_THEME_PRESET,
      customCss: '',
      locale: 'system',
      lastSeenVersion: '',
      defaultModel: DEFAULT_MODEL_ID,
      defaultImageModel: DEFAULT_IMAGE_MODEL_ID,
      defaultVideoModel: DEFAULT_VIDEO_MODEL_ID,
      defaultThinkingEnabled: false,
      defaultThinkingBudget: DEFAULT_THINKING_BUDGET,
      quickModel: '',
      translationModel: '',
      defaultApprovalMode: 'ask',
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
      webSearchProvider: 'duckduckgo',
      webSearchApiKey: '',
      webSearchBaseUrl: '',
      webSearchMaxResults: 5,
      webFetchEnabled: true,
      fontSize: 'md',
      messageDensity: 'comfortable',
      sendShortcut: 'enter',
      closeToTray: true,
      onboardingCompleted: false,
      networkProxyMode: 'system',
      networkProxyUrl: '',
      networkNoProxy: DEFAULT_NETWORK_NO_PROXY,
      voiceSttModel: '',
      voiceTtsEngine: 'system',
      voiceTtsModel: DEFAULT_VOICE_TTS_MODEL,
      voiceTtsVoice: DEFAULT_VOICE_TTS_VOICE,
      voiceTtsSpeed: 1,
      cloudSyncEnabled: false,
      cloudSyncProvider: 'webdav',
      cloudSyncEndpoint: '',
      cloudSyncBucket: '',
      cloudSyncRegion: 'auto',
      cloudSyncPath: DEFAULT_CLOUD_SYNC_PATH,
      cloudSyncUsername: '',
      cloudSyncAutoIntervalMins: 15,
      cloudSyncEncryptEnabled: true,
      cloudSyncIncludeApiKeys: false,
      cloudSyncLastSyncedAt: null,
      cloudSyncLastStatus: null,

      setTheme: (theme) => set({ theme }),
      setThemePreset: (themePreset) => {
        if (!VALID_THEME_PRESETS.has(themePreset)) return;
        set({ themePreset });
      },
      setCustomCss: (customCss) => set({ customCss }),
      setLocale: (locale) => {
        if (!VALID_LOCALES.has(locale)) return;
        set({ locale });
      },
      setLastSeenVersion: (version) => set({ lastSeenVersion: version.trim() }),
      setDefaultModel: (defaultModel) => {
        const migrated = migrateLegacyModelId(defaultModel.trim());
        if (!isModelKnown(migrated, get().providerCustomModels)) return;
        set({ defaultModel: migrated });
      },
      setDefaultImageModel: (model) => {
        const trimmed = model.trim();
        set({ defaultImageModel: trimmed || DEFAULT_IMAGE_MODEL_ID });
      },
      setDefaultVideoModel: (model) => {
        const trimmed = model.trim();
        set({ defaultVideoModel: trimmed || DEFAULT_VIDEO_MODEL_ID });
      },
      setDefaultThinkingEnabled: (defaultThinkingEnabled) =>
        set({ defaultThinkingEnabled }),
      setDefaultThinkingBudget: (defaultThinkingBudget) =>
        set({ defaultThinkingBudget }),
      setQuickModel: (model) => set({ quickModel: model.trim() }),
      setTranslationModel: (model) => set({ translationModel: model.trim() }),
      setDefaultApprovalMode: (defaultApprovalMode) =>
        set({ defaultApprovalMode }),
      toggleProviderEnabled: (providerId, enabled) =>
        set((state) => {
          const pid = providerId.trim();
          if (!pid) return state;
          const isCurrentlyDisabled = state.disabledProviders.includes(pid);
          if (enabled) {
            if (!isCurrentlyDisabled) return state;
            return {
              disabledProviders: state.disabledProviders.filter((id) => id !== pid),
            };
          }
          if (isCurrentlyDisabled) return state;
          return {
            disabledProviders: [...state.disabledProviders, pid],
          };
        }),
      toggleProviderModel: (providerId, modelId, enabled) =>
        set((state) => {
          const pid = providerId.trim();
          const mid = modelId.trim();
          if (!pid || !mid) return state;
          const current = state.providerHiddenModels[pid] ?? [];
          if (enabled) {
            if (!current.includes(mid)) return state;
            return {
              providerHiddenModels: {
                ...state.providerHiddenModels,
                [pid]: current.filter((id) => id !== mid),
              },
            };
          }
          if (current.includes(mid)) return state;
          return {
            providerHiddenModels: {
              ...state.providerHiddenModels,
              [pid]: [...current, mid],
            },
          };
        }),
      addProviderCustomModel: (providerId, modelId) =>
        set((state) => {
          const pid = providerId.trim();
          const mid = modelId.trim();
          if (!pid || !mid) return state;
          const current = state.providerCustomModels[pid] ?? [];
          const nextCustom = current.includes(mid) ? current : [...current, mid];
          const currentHidden = state.providerHiddenModels[pid] ?? [];
          const nextHidden = currentHidden.filter((id) => id !== mid);
          const customChanged = nextCustom !== current;
          const hiddenChanged = nextHidden.length !== currentHidden.length;
          if (!customChanged && !hiddenChanged) return state;
          return {
            ...(customChanged
              ? {
                  providerCustomModels: {
                    ...state.providerCustomModels,
                    [pid]: nextCustom,
                  },
                }
              : {}),
            ...(hiddenChanged
              ? {
                  providerHiddenModels: {
                    ...state.providerHiddenModels,
                    [pid]: nextHidden,
                  },
                }
              : {}),
          };
        }),
      removeProviderCustomModel: (providerId, modelId) =>
        set((state) => {
          const pid = providerId.trim();
          const mid = modelId.trim();
          if (!pid || !mid) return state;
          const current = state.providerCustomModels[pid] ?? [];
          if (!current.includes(mid)) return state;
          return {
            providerCustomModels: {
              ...state.providerCustomModels,
              [pid]: current.filter((id) => id !== mid),
            },
          };
        }),
      setProviderBaseUrlOverride: (providerId, url) =>
        set((state) => {
          const pid = providerId.trim();
          if (!pid) return state;
          const trimmed = url.trim();
          if (!trimmed) {
            if (!(pid in state.providerBaseUrlOverrides)) return state;
            const next = { ...state.providerBaseUrlOverrides };
            delete next[pid];
            return { providerBaseUrlOverrides: next };
          }
          return {
            providerBaseUrlOverrides: {
              ...state.providerBaseUrlOverrides,
              [pid]: trimmed,
            },
          };
        }),
      setWebSearchProvider: (webSearchProvider) => set({ webSearchProvider }),
      setWebSearchApiKey: (webSearchApiKey) => set({ webSearchApiKey }),
      setWebSearchBaseUrl: (webSearchBaseUrl) => set({ webSearchBaseUrl }),
      setWebSearchMaxResults: (count) =>
        set({ webSearchMaxResults: clampMaxResults(count) }),
      setWebFetchEnabled: (webFetchEnabled) => {
        set({ webFetchEnabled });
        const toolsState = useToolsStore.getState();
        const isDisabled = toolsState.disabled.includes('web_fetch');
        if (isDisabled !== !webFetchEnabled) {
          toolsState.setDisabled('web_fetch', !webFetchEnabled);
        }
      },
      setFontSize: (fontSize) => set({ fontSize }),
      setMessageDensity: (messageDensity) => set({ messageDensity }),
      setSendShortcut: (sendShortcut) => set({ sendShortcut }),
      setCloseToTray: (closeToTray) => set({ closeToTray }),
      setOnboardingCompleted: (onboardingCompleted) => set({ onboardingCompleted }),
      setNetworkProxyMode: (networkProxyMode) => {
        if (!VALID_PROXY_MODES.has(networkProxyMode)) return;
        set({ networkProxyMode });
      },
      setNetworkProxyUrl: (url) => set({ networkProxyUrl: url.trim() }),
      setNetworkNoProxy: (noProxy) => set({ networkNoProxy: noProxy.trim() }),
      setVoiceSttModel: (model) => set({ voiceSttModel: model.trim() }),
      setVoiceTtsEngine: (voiceTtsEngine) => {
        if (!VALID_TTS_ENGINES.has(voiceTtsEngine)) return;
        set({ voiceTtsEngine });
      },
      setVoiceTtsModel: (model) =>
        set({ voiceTtsModel: model.trim() || DEFAULT_VOICE_TTS_MODEL }),
      setVoiceTtsVoice: (voice) =>
        set({ voiceTtsVoice: voice.trim() || DEFAULT_VOICE_TTS_VOICE }),
      setVoiceTtsSpeed: (speed) => set({ voiceTtsSpeed: clampVoiceTtsSpeed(speed) }),
      updateCloudSyncSettings: (patch) =>
        set((state) => {
          const next: Partial<CloudSyncSettingsPatch> = {};
          if (typeof patch.cloudSyncEnabled === 'boolean') {
            next.cloudSyncEnabled = patch.cloudSyncEnabled;
          }
          if (
            patch.cloudSyncProvider !== undefined &&
            VALID_CLOUD_SYNC_PROVIDERS.has(patch.cloudSyncProvider)
          ) {
            next.cloudSyncProvider = patch.cloudSyncProvider;
          }
          if (typeof patch.cloudSyncEndpoint === 'string') {
            next.cloudSyncEndpoint = patch.cloudSyncEndpoint.trim();
          }
          if (typeof patch.cloudSyncBucket === 'string') {
            next.cloudSyncBucket = patch.cloudSyncBucket.trim();
          }
          if (typeof patch.cloudSyncRegion === 'string') {
            next.cloudSyncRegion = patch.cloudSyncRegion.trim() || 'auto';
          }
          if (typeof patch.cloudSyncPath === 'string') {
            next.cloudSyncPath = patch.cloudSyncPath.trim() || DEFAULT_CLOUD_SYNC_PATH;
          }
          if (typeof patch.cloudSyncUsername === 'string') {
            next.cloudSyncUsername = patch.cloudSyncUsername.trim();
          }
          if (typeof patch.cloudSyncAutoIntervalMins === 'number') {
            next.cloudSyncAutoIntervalMins = clampCloudSyncInterval(
              patch.cloudSyncAutoIntervalMins,
            );
          }
          if (typeof patch.cloudSyncEncryptEnabled === 'boolean') {
            next.cloudSyncEncryptEnabled = patch.cloudSyncEncryptEnabled;
          }
          if (typeof patch.cloudSyncIncludeApiKeys === 'boolean') {
            next.cloudSyncIncludeApiKeys = patch.cloudSyncIncludeApiKeys;
          }
          if (
            patch.cloudSyncLastSyncedAt === null ||
            typeof patch.cloudSyncLastSyncedAt === 'number'
          ) {
            next.cloudSyncLastSyncedAt = patch.cloudSyncLastSyncedAt;
          }
          if (
            patch.cloudSyncLastStatus === null ||
            typeof patch.cloudSyncLastStatus === 'string'
          ) {
            next.cloudSyncLastStatus = patch.cloudSyncLastStatus;
          }
          return { ...state, ...next };
        }),
      cleanupProviderReferences: (providerId, fallbackDefaultModel) =>
        set((state) => {
          const pid = providerId.trim();
          if (!pid) return state;

          const nextDisabled = state.disabledProviders.filter((id) => id !== pid);
          const nextHidden = { ...state.providerHiddenModels };
          delete nextHidden[pid];
          const nextCustom = { ...state.providerCustomModels };
          delete nextCustom[pid];
          const nextOverrides = { ...state.providerBaseUrlOverrides };
          delete nextOverrides[pid];

          const nextDefaultModel = modelBelongsToProvider(state.defaultModel, pid)
            ? fallbackDefaultModel && isModelKnown(fallbackDefaultModel, nextCustom)
              ? fallbackDefaultModel
              : DEFAULT_MODEL_ID
            : state.defaultModel;
          const nextQuickModel = modelBelongsToProvider(state.quickModel, pid)
            ? ''
            : state.quickModel;
          const nextTranslationModel = modelBelongsToProvider(state.translationModel, pid)
            ? ''
            : state.translationModel;
          const nextImageModel = modelBelongsToProvider(state.defaultImageModel, pid)
            ? DEFAULT_IMAGE_MODEL_ID
            : state.defaultImageModel;
          const nextVideoModel = modelBelongsToProvider(state.defaultVideoModel, pid)
            ? DEFAULT_VIDEO_MODEL_ID
            : state.defaultVideoModel;

          return {
            disabledProviders: nextDisabled,
            providerHiddenModels: nextHidden,
            providerCustomModels: nextCustom,
            providerBaseUrlOverrides: nextOverrides,
            defaultModel: nextDefaultModel,
            quickModel: nextQuickModel,
            translationModel: nextTranslationModel,
            defaultImageModel: nextImageModel,
            defaultVideoModel: nextVideoModel,
          };
        }),
    }),
    {
      name: STORAGE_KEY,
      version: 6,
      storage: createJSONStorage(() => localStorage),
      migrate,
      // v1 → v2 兼容:旧 key 读一次后立刻写回 v2 并删 v1
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        // 兜底规范化新增字段，兼容旧版本持久化数据
        if (!VALID_THEME_PRESETS.has(state.themePreset)) {
          state.themePreset = DEFAULT_THEME_PRESET;
        }
        if (typeof state.customCss !== 'string') state.customCss = '';
        if (!VALID_LOCALES.has(state.locale)) state.locale = 'system';
        if (typeof state.lastSeenVersion !== 'string') state.lastSeenVersion = '';
        if (!Array.isArray(state.disabledProviders)) state.disabledProviders = [];
        if (!isStringArrayMap(state.providerHiddenModels)) state.providerHiddenModels = {};
        if (!isStringArrayMap(state.providerCustomModels)) state.providerCustomModels = {};
        if (!isStringMap(state.providerBaseUrlOverrides)) state.providerBaseUrlOverrides = {};
        if (typeof state.quickModel !== 'string') state.quickModel = '';
        if (typeof state.translationModel !== 'string') state.translationModel = '';
        if (
          typeof state.defaultImageModel !== 'string' ||
          !state.defaultImageModel.trim()
        ) {
          state.defaultImageModel = DEFAULT_IMAGE_MODEL_ID;
        }
        if (
          typeof state.defaultVideoModel !== 'string' ||
          !state.defaultVideoModel.trim()
        ) {
          state.defaultVideoModel = DEFAULT_VIDEO_MODEL_ID;
        }
        if (!VALID_APPROVAL_MODES.has(state.defaultApprovalMode)) {
          state.defaultApprovalMode = 'ask';
        }
        if (!VALID_WEB_SEARCH_ENGINES.has(state.webSearchProvider)) {
          state.webSearchProvider = 'duckduckgo';
        }
        if (typeof state.webSearchApiKey !== 'string') state.webSearchApiKey = '';
        if (typeof state.webSearchBaseUrl !== 'string') state.webSearchBaseUrl = '';
        state.webSearchMaxResults = clampMaxResults(state.webSearchMaxResults);
        if (typeof state.webFetchEnabled !== 'boolean') state.webFetchEnabled = true;
        if (!VALID_FONT_SIZES.has(state.fontSize)) state.fontSize = 'md';
        if (!VALID_DENSITIES.has(state.messageDensity)) state.messageDensity = 'comfortable';
        if (!VALID_SEND_SHORTCUTS.has(state.sendShortcut)) state.sendShortcut = 'enter';
        if (typeof state.closeToTray !== 'boolean') state.closeToTray = true;
        if (typeof state.onboardingCompleted !== 'boolean') state.onboardingCompleted = false;
        if (!VALID_PROXY_MODES.has(state.networkProxyMode)) state.networkProxyMode = 'system';
        if (typeof state.networkProxyUrl !== 'string') state.networkProxyUrl = '';
        if (typeof state.networkNoProxy !== 'string') {
          state.networkNoProxy = DEFAULT_NETWORK_NO_PROXY;
        }
        if (typeof state.voiceSttModel !== 'string') state.voiceSttModel = '';
        if (!VALID_TTS_ENGINES.has(state.voiceTtsEngine)) state.voiceTtsEngine = 'system';
        if (typeof state.voiceTtsModel !== 'string' || !state.voiceTtsModel.trim()) {
          state.voiceTtsModel = DEFAULT_VOICE_TTS_MODEL;
        }
        if (typeof state.voiceTtsVoice !== 'string' || !state.voiceTtsVoice.trim()) {
          state.voiceTtsVoice = DEFAULT_VOICE_TTS_VOICE;
        }
        state.voiceTtsSpeed = clampVoiceTtsSpeed(state.voiceTtsSpeed);
        if (typeof state.cloudSyncEnabled !== 'boolean') state.cloudSyncEnabled = false;
        if (!VALID_CLOUD_SYNC_PROVIDERS.has(state.cloudSyncProvider)) {
          state.cloudSyncProvider = 'webdav';
        }
        if (typeof state.cloudSyncEndpoint !== 'string') state.cloudSyncEndpoint = '';
        if (typeof state.cloudSyncBucket !== 'string') state.cloudSyncBucket = '';
        if (typeof state.cloudSyncRegion !== 'string' || !state.cloudSyncRegion.trim()) {
          state.cloudSyncRegion = 'auto';
        }
        if (typeof state.cloudSyncPath !== 'string' || !state.cloudSyncPath.trim()) {
          state.cloudSyncPath = DEFAULT_CLOUD_SYNC_PATH;
        }
        if (typeof state.cloudSyncUsername !== 'string') state.cloudSyncUsername = '';
        state.cloudSyncAutoIntervalMins = clampCloudSyncInterval(
          state.cloudSyncAutoIntervalMins,
        );
        if (typeof state.cloudSyncEncryptEnabled !== 'boolean') {
          state.cloudSyncEncryptEnabled = true;
        }
        if (typeof state.cloudSyncIncludeApiKeys !== 'boolean') {
          state.cloudSyncIncludeApiKeys = false;
        }
        if (
          state.cloudSyncLastSyncedAt !== null &&
          typeof state.cloudSyncLastSyncedAt !== 'number'
        ) {
          state.cloudSyncLastSyncedAt = null;
        }
        if (
          state.cloudSyncLastStatus !== null &&
          typeof state.cloudSyncLastStatus !== 'string'
        ) {
          state.cloudSyncLastStatus = null;
        }

        // defaultModel / quickModel / translationModel 合法性校验与旧模型迁移
        state.defaultModel = resolveDefaultModel(
          state.defaultModel,
          state.providerCustomModels,
        );
        if (state.quickModel) {
          state.quickModel = migrateLegacyModelId(state.quickModel);
        }
        if (state.translationModel) {
          state.translationModel = migrateLegacyModelId(state.translationModel);
        }
        // 一次性 v1 迁移:把 v1 key 的内容搬到 v2,然后删 v1
        try {
          const legacy = localStorage.getItem(LEGACY_KEY);
          if (legacy) {
            const parsed = JSON.parse(legacy) as Partial<Persisted>;
            // 仅当 v2 还没写入时迁移
            if (parsed.defaultModel) {
              const migratedLegacy = migrateLegacyModelId(parsed.defaultModel);
              if (isModelKnown(migratedLegacy)) {
                state.defaultModel = migratedLegacy;
              }
            }
            state.theme = 'light';
            if (typeof parsed.defaultThinkingEnabled === 'boolean') {
              state.defaultThinkingEnabled = parsed.defaultThinkingEnabled;
            }
            if (typeof parsed.defaultThinkingBudget === 'number') {
              state.defaultThinkingBudget = parsed.defaultThinkingBudget;
            }
            localStorage.removeItem(LEGACY_KEY);
          }
        } catch {
          // ignore
        }
      },
      // 只持久化字段,排除函数
      partialize: (s) => ({
        theme: s.theme,
        themePreset: s.themePreset,
        customCss: s.customCss,
        locale: s.locale,
        lastSeenVersion: s.lastSeenVersion,
        defaultModel: s.defaultModel,
        defaultImageModel: s.defaultImageModel,
        defaultVideoModel: s.defaultVideoModel,
        defaultThinkingEnabled: s.defaultThinkingEnabled,
        defaultThinkingBudget: s.defaultThinkingBudget,
        quickModel: s.quickModel,
        translationModel: s.translationModel,
        defaultApprovalMode: s.defaultApprovalMode,
        disabledProviders: s.disabledProviders,
        providerHiddenModels: s.providerHiddenModels,
        providerCustomModels: s.providerCustomModels,
        providerBaseUrlOverrides: s.providerBaseUrlOverrides,
        webSearchProvider: s.webSearchProvider,
        webSearchApiKey: s.webSearchApiKey,
        webSearchBaseUrl: s.webSearchBaseUrl,
        webSearchMaxResults: s.webSearchMaxResults,
        webFetchEnabled: s.webFetchEnabled,
        fontSize: s.fontSize,
        messageDensity: s.messageDensity,
        sendShortcut: s.sendShortcut,
        closeToTray: s.closeToTray,
        onboardingCompleted: s.onboardingCompleted,
        networkProxyMode: s.networkProxyMode,
        networkProxyUrl: s.networkProxyUrl,
        networkNoProxy: s.networkNoProxy,
        voiceSttModel: s.voiceSttModel,
        voiceTtsEngine: s.voiceTtsEngine,
        voiceTtsModel: s.voiceTtsModel,
        voiceTtsVoice: s.voiceTtsVoice,
        voiceTtsSpeed: s.voiceTtsSpeed,
        cloudSyncEnabled: s.cloudSyncEnabled,
        cloudSyncProvider: s.cloudSyncProvider,
        cloudSyncEndpoint: s.cloudSyncEndpoint,
        cloudSyncBucket: s.cloudSyncBucket,
        cloudSyncRegion: s.cloudSyncRegion,
        cloudSyncPath: s.cloudSyncPath,
        cloudSyncUsername: s.cloudSyncUsername,
        cloudSyncAutoIntervalMins: s.cloudSyncAutoIntervalMins,
        cloudSyncEncryptEnabled: s.cloudSyncEncryptEnabled,
        cloudSyncIncludeApiKeys: s.cloudSyncIncludeApiKeys,
        cloudSyncLastSyncedAt: s.cloudSyncLastSyncedAt,
        cloudSyncLastStatus: s.cloudSyncLastStatus,
      }),
    },
  ),
);

/** 在文档根上应用 theme class，并同步 body[theme-mode] 以兼容 Cherry Studio 自定义 CSS */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false;
  const resolved =
    theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
  root.classList.toggle('dark', resolved === 'dark');
  root.classList.toggle('light', resolved === 'light');
  document.body?.setAttribute('theme-mode', resolved);
}

/** 在文档根上同步应用显示偏好（主题 + 语言 + 配色预设 + 自定义 CSS + 字号缩放 + 消息密度） */
export function applyDisplayPreferences(prefs: DisplayPreferences): void {
  if (typeof document === 'undefined') return;
  if (prefs.theme !== undefined) {
    applyTheme(prefs.theme);
  }
  const root = document.documentElement;
  root.lang = resolveLocale(prefs.locale ?? 'system');
  if (prefs.themePreset !== undefined && VALID_THEME_PRESETS.has(prefs.themePreset)) {
    root.dataset.themePreset = prefs.themePreset;
  }
  if (prefs.customCss !== undefined) {
    const trimmedCss = prefs.customCss.trim();
    const existingStyle = document.getElementById(CUSTOM_CSS_STYLE_ID);
    if (trimmedCss) {
      const styleEl =
        existingStyle instanceof HTMLStyleElement
          ? existingStyle
          : document.createElement('style');
      styleEl.id = CUSTOM_CSS_STYLE_ID;
      styleEl.textContent = prefs.customCss;
      if (!styleEl.parentNode) {
        document.head.appendChild(styleEl);
      }
    } else if (existingStyle) {
      existingStyle.remove();
    }
  }
  root.dataset.fontSize = prefs.fontSize;
  root.dataset.density = prefs.messageDensity;
}

// 工具函数
export { isModelKnown };
export type { ModelInfo };
