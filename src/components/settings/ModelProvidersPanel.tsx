import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLinesIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CpuIcon,
  DatabaseIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FilmIcon,
  ImageIcon,
  KeyRoundIcon,
  LinkIcon,
  ListIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  StarIcon,
  Trash2Icon,
  WrenchIcon,
  XCircleIcon,
  XIcon,
} from 'lucide-react';

import { useSettings } from '@/hooks/useSettings';
import { LISTABLE_PROVIDERS_FRONTEND, useModels } from '@/hooks/useModels';
import { openExternalUrl } from '@/lib/external-links';
import { isProviderDisabled } from '@/lib/model-routing';
import { encodeProviderShareCode } from '@/lib/provider-share';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { useModelsStore } from '@/stores/models';
import {
  normalizeBaseUrl,
  useCustomProvidersStore,
  validateCustomProviderInput,
  type CustomProvider,
  type CustomProviderInput,
  type CustomProviderProtocol,
  type CustomProviderStreamMode,
} from '@/stores/customProviders';
import { testCustomProviderChat } from '@/lib/customProviders';
import {
  deleteApiKey,
  getApiKey,
  getApiKeyStatus,
  listCustomProviderModels,
  listProviderModels,
  setApiKey,
  syncApiKeyStatus,
  type ApiKeyStatus,
} from '@/lib/keyring';
import { discoverLocalModels } from '@/lib/workstation';
import {
  ALL_PROVIDER_IDS,
  MODEL_REGISTRY,
  PROVIDERS,
  getProviderOfModel,
  isCustomModelId,
  isCustomProviderId,
  isStaticProviderId,
  makeCustomModelId,
  type CustomProviderId,
  type StaticProviderId,
} from '@/types/providers';
import type { LocalModelDiscovery, LocalModelRuntime } from '@/types/workstation';
import { cn } from '@/lib/utils';
import {
  BUILTIN_PROVIDER_META,
  LOCAL_RUNTIME_META,
  PROTOCOL_LABELS,
  STREAM_MODE_LABELS,
  buildEndpointPreview,
  getCustomProviderBadgeStyle,
  getProviderMonogram,
  groupModelsByFamily,
  inferModelEntry,
  inferModelModality,
  type ProviderModelEntry,
} from '@/components/settings/providerCatalog';
import {
  isDefaultPlaceholderModelList,
  isModelUnavailableError,
  pickBestProbeModels,
  selectAutoSyncModels,
} from '@/components/settings/providerProbe';
import { AddProviderModal } from '@/components/settings/AddProviderModal';
import { ManageModelsModal } from '@/components/settings/ManageModelsModal';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
import { Switch } from '@/components/ui/switch';

type SelectionId =
  | StaticProviderId
  | CustomProviderId
  | `local:${LocalModelRuntime}`;

interface ConnectivityStatus {
  kind: 'idle' | 'ok' | 'error';
  latencyMs?: number;
  message?: string;
}

const LOCAL_RUNTIMES: readonly LocalModelRuntime[] = ['ollama', 'lmstudio'];
const LOCAL_LOOPBACK_URL_RE = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i;

function isLocalLoopbackUrl(url: string): boolean {
  return LOCAL_LOOPBACK_URL_RE.test(url.trim());
}

function isLocalSelection(id: SelectionId): id is `local:${LocalModelRuntime}` {
  return id.startsWith('local:');
}

function uniqIds(ids: readonly string[]): string[] {
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
}

function maybePromoteCustomProviderAsDefaultModel(provider: {
  id: CustomProviderId;
  protocol: CustomProviderProtocol;
  modelIds: readonly string[];
  selectedModelId: string;
  enabled: boolean;
}): boolean {
  if (!provider.enabled || isProviderDisabled(provider.id)) {
    return false;
  }

  const settings = useSettingsStore.getState();
  const currentDefault = settings.defaultModel.trim();
  const keys = useProviderKeysStore.getState().keys;

  let shouldPromote = !currentDefault;
  if (
    currentDefault &&
    !isCustomModelId(currentDefault) &&
    !isCustomProviderId(currentDefault)
  ) {
    let staticProvider: StaticProviderId | null =
      getProviderOfModel(currentDefault);
    if (!staticProvider) {
      for (const pid of ALL_PROVIDER_IDS) {
        if ((settings.providerCustomModels[pid] ?? []).includes(currentDefault)) {
          staticProvider = pid;
          break;
        }
      }
    }
    if (staticProvider) {
      const configured = Boolean(keys[staticProvider]?.configured);
      const disabled = isProviderDisabled(staticProvider);
      if (!configured || disabled) {
        shouldPromote = true;
      }
    }
  }

  if (!shouldPromote) return false;

  const chatModels = provider.modelIds.filter(
    (id) => inferModelModality(id) === 'chat',
  );
  const preferredChatModel =
    (provider.selectedModelId && chatModels.includes(provider.selectedModelId)
      ? provider.selectedModelId
      : pickBestProbeModels(chatModels, provider.protocol, 1)[0]) ||
    chatModels[0] ||
    provider.selectedModelId ||
    provider.modelIds[0] ||
    '';

  if (!preferredChatModel) return false;

  settings.setDefaultModel(makeCustomModelId(provider.id, preferredChatModel));
  return true;
}

function ModelCapabilityBadges({ model }: { model: ProviderModelEntry }) {
  if (model.modality === 'image') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-sky-500/30 bg-sky-500/8 px-1.5 py-0 text-[10px] text-sky-700 dark:text-sky-300"
      >
        <ImageIcon className="size-2.5" />
        生图
      </Badge>
    );
  }
  if (model.modality === 'video') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-violet-500/30 bg-violet-500/8 px-1.5 py-0 text-[10px] text-violet-700 dark:text-violet-300"
      >
        <FilmIcon className="size-2.5" />
        生视频
      </Badge>
    );
  }
  if (model.modality === 'embedding') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-border bg-muted/60 px-1.5 py-0 text-[10px] text-muted-foreground"
      >
        <DatabaseIcon className="size-2.5" />
        向量
      </Badge>
    );
  }
  if (model.modality === 'audio') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-teal-500/30 bg-teal-500/8 px-1.5 py-0 text-[10px] text-teal-700 dark:text-teal-300"
      >
        <AudioLinesIcon className="size-2.5" />
        语音
      </Badge>
    );
  }

  return (
    <>
      {model.supportsThinking && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-indigo-500/30 bg-indigo-500/8 px-1.5 py-0 text-[10px] text-indigo-700 dark:text-indigo-300"
        >
          <BrainIcon className="size-2.5" />
          推理
        </Badge>
      )}
      {model.supportsVision && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-emerald-500/30 bg-emerald-500/8 px-1.5 py-0 text-[10px] text-emerald-700 dark:text-emerald-300"
        >
          <EyeIcon className="size-2.5" />
          视觉
        </Badge>
      )}
      {model.supportsTools && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-amber-500/30 bg-amber-500/8 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
        >
          <WrenchIcon className="size-2.5" />
          工具
        </Badge>
      )}
    </>
  );
}

export function ModelProvidersPanel() {
  const { keys } = useSettings();
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const customHydrated = useCustomProvidersStore((s) => s.hydrated);
  const hydrateCustom = useCustomProvidersStore((s) => s.hydrate);
  const createProvider = useCustomProvidersStore((s) => s.createProvider);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);

  const [selectedId, setSelectedId] = useState<SelectionId>('anthropic');
  const [searchQuery, setSearchQuery] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [narrowListOpen, setNarrowListOpen] = useState(false);
  const [customKeyConfigured, setCustomKeyConfigured] = useState<
    Record<string, boolean>
  >({});
  const [customDetailDirty, setCustomDetailDirty] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<SelectionId | null>(null);

  const [localDiscoveries, setLocalDiscoveries] = useState<LocalModelDiscovery[]>([]);
  const [scanningLocal, setScanningLocal] = useState(false);

  useEffect(() => {
    if (!customHydrated) void hydrateCustom();
  }, [customHydrated, hydrateCustom]);

  // 同步全部自定义服务商的密钥配置状态，确保侧栏徽章同时校验 enabled && configured
  useEffect(() => {
    if (customProviders.length === 0) {
      setCustomKeyConfigured((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    let active = true;
    void Promise.all(
      customProviders.map(async (provider) => {
        if (isLocalLoopbackUrl(provider.baseUrl)) {
          return [provider.id, true] as const;
        }
        try {
          const status = await getApiKeyStatus(provider.id);
          return [provider.id, Boolean(status?.configured)] as const;
        } catch {
          return [provider.id, false] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setCustomKeyConfigured((prev) => {
        const prevKeys = Object.keys(prev);
        if (
          prevKeys.length === entries.length &&
          entries.every(([k, v]) => prev[k] === v)
        ) {
          return prev;
        }
        return Object.fromEntries(entries);
      });
    });
    return () => {
      active = false;
    };
  }, [customProviders]);

  const requestSelect = useCallback(
    (nextId: SelectionId) => {
      if (nextId === selectedId) {
        setNarrowListOpen(false);
        return;
      }
      if (isCustomProviderId(selectedId) && customDetailDirty) {
        setPendingSelection(nextId);
        return;
      }
      setSelectedId(nextId);
      setNarrowListOpen(false);
    },
    [customDetailDirty, selectedId],
  );

  const scanLocalRuntimes = useCallback(async () => {
    setScanningLocal(true);
    try {
      const result = await discoverLocalModels();
      setLocalDiscoveries(Array.isArray(result) ? result : []);
    } catch {
      setLocalDiscoveries([]);
    } finally {
      setScanningLocal(false);
    }
  }, []);

  useEffect(() => {
    void scanLocalRuntimes();
  }, [scanLocalRuntimes]);

  // 若选中的自定义 provider 被删除，回退到 anthropic
  useEffect(() => {
    if (
      isCustomProviderId(selectedId) &&
      !customProviders.some((p) => p.id === selectedId)
    ) {
      setSelectedId('anthropic');
    }
  }, [customProviders, selectedId]);

  const disabledSet = useMemo(
    () => new Set(disabledProviders),
    [disabledProviders],
  );

  const localByRuntime = useMemo(() => {
    const map = new Map<LocalModelRuntime, LocalModelDiscovery>();
    for (const item of localDiscoveries) {
      map.set(item.runtime, item);
    }
    return map;
  }, [localDiscoveries]);

  const customByNormalizedUrl = useMemo(() => {
    const map = new Map<string, CustomProvider>();
    for (const provider of customProviders) {
      map.set(normalizeBaseUrl(provider.baseUrl), provider);
    }
    return map;
  }, [customProviders]);

  const q = searchQuery.trim().toLowerCase();

  const filteredBuiltins = useMemo(
    () =>
      ALL_PROVIDER_IDS.filter((id) => {
        if (!q) return true;
        const meta = BUILTIN_PROVIDER_META[id];
        return (
          meta.label.toLowerCase().includes(q) || id.toLowerCase().includes(q)
        );
      }),
    [q],
  );

  const filteredLocals = useMemo(
    () =>
      LOCAL_RUNTIMES.filter((runtime) => {
        if (!q) return true;
        const meta = LOCAL_RUNTIME_META[runtime];
        return (
          meta.label.toLowerCase().includes(q) || runtime.toLowerCase().includes(q)
        );
      }),
    [q],
  );

  const filteredCustoms = useMemo(
    () =>
      customProviders.filter((provider) => {
        if (!q) return true;
        return (
          provider.name.toLowerCase().includes(q) ||
          provider.baseUrl.toLowerCase().includes(q)
        );
      }),
    [customProviders, q],
  );

  const selectedCustomProvider = useMemo(
    () =>
      isCustomProviderId(selectedId)
        ? customProviders.find((p) => p.id === selectedId) ?? null
        : null,
    [customProviders, selectedId],
  );

  const handleActivateLocalRuntime = useCallback(
    async (discovery: LocalModelDiscovery) => {
      const existing = customByNormalizedUrl.get(normalizeBaseUrl(discovery.baseUrl));
      if (existing) {
        setSelectedId(existing.id);
        return;
      }
      const models = uniqIds(discovery.models);
      const meta = LOCAL_RUNTIME_META[discovery.runtime];
      const created = await createProvider({
        name: `${meta.label} 本地服务`,
        protocol: 'openai-compatible',
        baseUrl: discovery.baseUrl,
        modelIds: models.length > 0 ? models : ['llama3.2'],
        selectedModelId: models[0] ?? 'llama3.2',
        supportsThinking: false,
        supportsTools: true,
        streamMode: 'auto',
      });
      setSelectedId(created.id);
    },
    [createProvider, customByNormalizedUrl],
  );

  const handleCustomDeleted = useCallback(() => {
    setCustomDetailDirty(false);
    setSelectedId('anthropic');
  }, []);

  const handleCustomKeyConfiguredChange = useCallback(
    (providerId: string, configured: boolean) => {
      setCustomKeyConfigured((prev) =>
        prev[providerId] === configured
          ? prev
          : {
              ...prev,
              [providerId]: configured,
            },
      );
    },
    [],
  );

  const handleProviderCreated = useCallback((id: CustomProviderId) => {
    setCustomDetailDirty(false);
    setSelectedId(id);
  }, []);

  const selectedDisplayLabel = useMemo(() => {
    if (isStaticProviderId(selectedId)) return BUILTIN_PROVIDER_META[selectedId].label;
    if (isLocalSelection(selectedId)) {
      const rt = selectedId.slice('local:'.length) as LocalModelRuntime;
      return LOCAL_RUNTIME_META[rt].label;
    }
    return selectedCustomProvider?.name ?? '模型服务';
  }, [selectedCustomProvider, selectedId]);

  return (
    <div
      className="@container flex h-full min-h-0 flex-1 overflow-hidden"
      data-testid="model-providers-panel"
    >
      <div className="relative grid h-full min-h-0 flex-1 grid-cols-1 overflow-hidden @[560px]:grid-cols-[188px_minmax(0,1fr)] @[760px]:grid-cols-[236px_minmax(0,1fr)]">
        {/* 窄屏遮罩 */}
      {narrowListOpen && (
        <button
          type="button"
          aria-label="关闭模型服务商列表"
          onClick={() => setNarrowListOpen(false)}
          className="absolute inset-0 z-20 bg-black/25 @[560px]:hidden"
        />
      )}

      {/* Left Column: Unified Provider List (narrow drawer <560px, 184px 560-760px, 236px 760px+) */}
      <aside
        className={cn(
          'flex min-h-0 flex-col border-r bg-surface-subtle/95 transition-transform duration-200 @[560px]:static @[560px]:z-auto @[560px]:w-auto @[560px]:translate-x-0 @[560px]:bg-surface-subtle/50',
          narrowListOpen
            ? 'absolute inset-y-0 left-0 z-30 w-60 translate-x-0 shadow-lg'
            : 'absolute inset-y-0 left-0 z-30 w-60 -translate-x-full @[560px]:translate-x-0',
        )}
      >
        <div className="flex items-center gap-1.5 border-b p-2.5">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索模型平台…"
              aria-label="搜索模型平台"
              className="h-8 bg-background pl-8 text-xs"
            />
          </div>
          {narrowListOpen && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="收起服务商列表"
              className="size-7 shrink-0 @[560px]:hidden"
              onClick={() => setNarrowListOpen(false)}
            >
              <XIcon className="size-3.5" />
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
          {/* Built-in Providers */}
          {filteredBuiltins.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                内置平台
              </div>
              {filteredBuiltins.map((id) => {
                const meta = BUILTIN_PROVIDER_META[id];
                const isSelected = selectedId === id;
                const isConfigured = keys[id].configured;
                const isEnabled = !disabledSet.has(id);
                const isOn = isConfigured && isEnabled;

                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => requestSelect(id)}
                    className={cn(
                      'claw-press group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      isSelected
                        ? 'bg-primary/10 text-foreground shadow-2xs ring-1 ring-primary/20 dark:bg-primary/20'
                        : 'text-foreground/85 hover:bg-muted/70 hover:text-foreground',
                    )}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-primary"
                      />
                    )}
                    <span
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-lg border text-xs font-semibold transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]',
                        meta.accentBg,
                        meta.accentText,
                        meta.accentBorder,
                      )}
                    >
                      {meta.monogram}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                      {meta.label}
                    </span>
                    {isOn ? (
                      <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-700 dark:text-emerald-400">
                        ON
                      </span>
                    ) : !isEnabled ? (
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                        OFF
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          {/* Local Runtimes */}
          {filteredLocals.length > 0 && (
            <div className="space-y-0.5">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                  本地运行时
                </span>
                <button
                  type="button"
                  aria-label="刷新本地运行时探测"
                  onClick={() => void scanLocalRuntimes()}
                  className="claw-press rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                >
                  <RefreshCwIcon
                    className={cn('size-3', scanningLocal && 'animate-spin')}
                  />
                </button>
              </div>
              {filteredLocals.map((runtime) => {
                const meta = LOCAL_RUNTIME_META[runtime];
                const itemId: SelectionId = `local:${runtime}`;
                const isSelected = selectedId === itemId;
                const discovery = localByRuntime.get(runtime);
                const detected = Boolean(discovery?.available);

                return (
                  <button
                    key={runtime}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => requestSelect(itemId)}
                    className={cn(
                      'claw-press group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      isSelected
                        ? 'bg-primary/10 text-foreground shadow-2xs ring-1 ring-primary/20 dark:bg-primary/20'
                        : 'text-foreground/85 hover:bg-muted/70 hover:text-foreground',
                    )}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-primary"
                      />
                    )}
                    <span
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]',
                        meta.accentBg,
                        meta.accentText,
                        meta.accentBorder,
                      )}
                    >
                      {meta.monogram}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                      {meta.label}
                    </span>
                    {detected && (
                      <span className="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary tabular-nums">
                        本地 {discovery?.models.length ?? 0}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Custom Providers */}
          {filteredCustoms.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 pb-1 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                自定义服务商
              </div>
              {filteredCustoms.map((provider) => {
                const isSelected = selectedId === provider.id;
                const style = getCustomProviderBadgeStyle(provider.name);
                const isEnabled = provider.enabled && !disabledSet.has(provider.id);
                const isConfigured =
                  isLocalLoopbackUrl(provider.baseUrl) ||
                  Boolean(customKeyConfigured[provider.id]);

                return (
                  <button
                    key={provider.id}
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => requestSelect(provider.id)}
                    className={cn(
                      'claw-press group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      isSelected
                        ? 'bg-primary/10 text-foreground shadow-2xs ring-1 ring-primary/20 dark:bg-primary/20'
                        : 'text-foreground/85 hover:bg-muted/70 hover:text-foreground',
                    )}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-primary"
                      />
                    )}
                    <span
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]',
                        style.bg,
                        style.text,
                        style.border,
                      )}
                    >
                      {getProviderMonogram(provider.name)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                      {provider.name}
                    </span>
                    {!isEnabled ? (
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                        OFF
                      </span>
                    ) : isConfigured ? (
                      <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-700 dark:text-emerald-400">
                        ON
                      </span>
                    ) : (
                      <span className="shrink-0 rounded-full border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
                        未配 Key
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {filteredBuiltins.length === 0 &&
            filteredLocals.length === 0 &&
            filteredCustoms.length === 0 && (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                未找到匹配的模型平台
              </div>
            )}
        </div>

        {/* Bottom Pinned Add Button */}
        <div className="border-t bg-background/80 p-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="claw-press w-full justify-center gap-1.5"
            onClick={() => {
              setNarrowListOpen(false);
              setAddModalOpen(true);
            }}
          >
            <PlusIcon className="size-3.5" />
            添加
          </Button>
        </div>
      </aside>

      {/* Right Column: Selected Provider Detail Panel */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* 窄屏顶部服务商切换栏 */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-surface-subtle/40 px-4 @[560px]:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => setNarrowListOpen(true)}
          >
            <ListIcon className="size-3.5" />
            切换平台：{selectedDisplayLabel}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="新增服务商"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => setAddModalOpen(true)}
          >
            <PlusIcon className="size-3.5" />
            新增
          </Button>
        </div>

        <div
          className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 @[560px]:px-6 @[560px]:py-5"
          data-testid="settings-content-scroll"
        >
          <div key={selectedId} className="claw-panel-enter">
            {isStaticProviderId(selectedId) ? (
              <BuiltinProviderDetail key={selectedId} providerId={selectedId} />
            ) : isLocalSelection(selectedId) ? (
              <LocalRuntimeDetail
                key={selectedId}
                runtime={selectedId.slice('local:'.length) as LocalModelRuntime}
                discovery={
                  localByRuntime.get(
                    selectedId.slice('local:'.length) as LocalModelRuntime,
                  ) ?? null
                }
                scanning={scanningLocal}
                existingCustom={
                  customByNormalizedUrl.get(
                    normalizeBaseUrl(
                      localByRuntime.get(
                        selectedId.slice('local:'.length) as LocalModelRuntime,
                      )?.baseUrl ??
                        LOCAL_RUNTIME_META[
                          selectedId.slice('local:'.length) as LocalModelRuntime
                        ].defaultBaseUrl,
                    ),
                  ) ?? null
                }
                onRescan={scanLocalRuntimes}
                onActivate={handleActivateLocalRuntime}
                onOpenExisting={requestSelect}
              />
            ) : selectedCustomProvider ? (
              <CustomProviderDetail
                key={selectedCustomProvider.id}
                provider={selectedCustomProvider}
                onDeleted={handleCustomDeleted}
                onDirtyChange={setCustomDetailDirty}
                onKeyConfiguredChange={handleCustomKeyConfiguredChange}
              />
            ) : null}
          </div>
        </div>
      </div>

      <AddProviderModal
        open={addModalOpen}
        onOpenChange={setAddModalOpen}
        onCreated={handleProviderCreated}
      />

      <ConfirmDialog
        open={pendingSelection !== null}
        onOpenChange={(open) => {
          if (!open) setPendingSelection(null);
        }}
        title="存在未保存的服务商配置修改"
        description="当前自定义服务商的 Base URL、协议、流式模式或能力开关尚未保存。切换服务商将丢失这些更改，确定离开吗？"
        confirmText="放弃修改并切换"
        cancelText="留在此页"
        destructive
        onConfirm={() => {
          if (pendingSelection) {
            setCustomDetailDirty(false);
            setSelectedId(pendingSelection);
            setPendingSelection(null);
            setNarrowListOpen(false);
          }
        }}
      />
      </div>
    </div>
  );
}

// ── Built-in Provider Detail Panel ───────────────────────────────────────────

function BuiltinProviderDetail({
  providerId,
}: {
  providerId: StaticProviderId;
}) {
  const meta = BUILTIN_PROVIDER_META[providerId];
  const providerMeta = PROVIDERS[providerId];
  const { keys, saveKey, removeKey, syncOne } = useSettings();
  const keyState = keys[providerId];
  const { mergedByProvider, fetchProvider, resetProvider, loading: modelsLoading } =
    useModels();
  const setModelsIds = useModelsStore((s) => s.setIds);

  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const toggleProviderEnabled = useSettingsStore((s) => s.toggleProviderEnabled);
  const providerHiddenModels = useSettingsStore((s) => s.providerHiddenModels);
  const toggleProviderModel = useSettingsStore((s) => s.toggleProviderModel);
  const providerCustomModels = useSettingsStore((s) => s.providerCustomModels);
  const addProviderCustomModel = useSettingsStore((s) => s.addProviderCustomModel);
  const removeProviderCustomModel = useSettingsStore(
    (s) => s.removeProviderCustomModel,
  );
  const providerBaseUrlOverrides = useSettingsStore(
    (s) => s.providerBaseUrlOverrides,
  );
  const setProviderBaseUrlOverride = useSettingsStore(
    (s) => s.setProviderBaseUrlOverride,
  );
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<ConnectivityStatus>({ kind: 'idle' });

  const [modelSearch, setModelSearch] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newModelInput, setNewModelInput] = useState('');
  const [manageModalOpen, setManageModalOpen] = useState(false);
  const [modalFetchError, setModalFetchError] = useState<string | null>(null);
  const [modalFetchNotice, setModalFetchNotice] = useState<string | null>(null);
  const [collapsedFamilies, setCollapsedFamilies] = useState<Record<string, boolean>>(
    {},
  );

  const isEnabled = !disabledProviders.includes(providerId);
  const baseUrlOverride = providerBaseUrlOverrides[providerId] ?? '';
  const effectiveBaseUrl = baseUrlOverride.trim() || meta.defaultBaseUrl;
  const endpointPreview = useMemo(
    () => buildEndpointPreview(effectiveBaseUrl, meta.protocol, providerId),
    [effectiveBaseUrl, meta.protocol, providerId],
  );

  const hiddenSet = useMemo(
    () => new Set(providerHiddenModels[providerId] ?? []),
    [providerHiddenModels, providerId],
  );
  const customAddedList = useMemo(
    () => providerCustomModels[providerId] ?? [],
    [providerCustomModels, providerId],
  );
  const customAddedSet = useMemo(() => new Set(customAddedList), [customAddedList]);

  const allCandidateIds = useMemo(
    () => uniqIds([...mergedByProvider[providerId], ...customAddedList]),
    [customAddedList, mergedByProvider, providerId],
  );

  const activeModelIds = useMemo(
    () => allCandidateIds.filter((id) => !hiddenSet.has(id)),
    [allCandidateIds, hiddenSet],
  );
  const activeModelSet = useMemo(() => new Set(activeModelIds), [activeModelIds]);

  const visibleEntries = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return activeModelIds
      .map((id) =>
        inferModelEntry(id, { isCustomAdded: customAddedSet.has(id) }),
      )
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.id.toLowerCase().includes(q) ||
          entry.label.toLowerCase().includes(q) ||
          entry.family.toLowerCase().includes(q)
        );
      });
  }, [activeModelIds, customAddedSet, modelSearch]);

  const groupedVisible = useMemo(
    () => groupModelsByFamily(visibleEntries),
    [visibleEntries],
  );

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    setCheckStatus({ kind: 'idle' });
    try {
      await saveKey(providerId, trimmed);
      setApiKeyInput('');
      if (LISTABLE_PROVIDERS_FRONTEND.includes(providerId)) {
        await fetchProvider(providerId, { force: true });
      }
    } catch {
      // 错误已在 keyState.error 中显示
    }
  };

  const handleCheckConnection = async () => {
    setChecking(true);
    setCheckStatus({ kind: 'idle' });
    const startedAt = performance.now();
    try {
      const typedKey = apiKeyInput.trim();
      if (!typedKey && !keyState.configured) {
        setCheckStatus({
          kind: 'error',
          message: '请先输入或保存 API 密钥后再检测连接',
        });
        return;
      }
      const key = typedKey || (await getApiKey(providerId));
      const hasBaseUrlOverride = Boolean(baseUrlOverride.trim());
      const probeModel =
        activeModelIds[0] ?? MODEL_REGISTRY[providerId][0]?.id ?? 'claude-sonnet-4-6';

      if (hasBaseUrlOverride) {
        try {
          const fetched = await listCustomProviderModels({
            protocol: meta.protocol,
            baseUrl: effectiveBaseUrl,
            apiKey: key,
          });
          setModelsIds(providerId, fetched);
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          setCheckStatus({
            kind: 'ok',
            latencyMs,
            message: `已获取 ${fetched.length} 个模型`,
          });
        } catch (listErr) {
          const listMsg =
            listErr instanceof Error ? listErr.message : String(listErr);
          if (
            /\b(401|402|403)\b|invalid_api_key|unauthorized|insufficient/i.test(
              listMsg,
            )
          ) {
            throw listErr;
          }
          await testCustomProviderChat({
            protocol: meta.protocol,
            streamMode: 'auto',
            baseUrl: effectiveBaseUrl,
            apiKey: key,
            model: probeModel,
          });
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          setCheckStatus({ kind: 'ok', latencyMs });
        }
      } else if (LISTABLE_PROVIDERS_FRONTEND.includes(providerId)) {
        const fetched = await listProviderModels(providerId, key);
        setModelsIds(providerId, fetched);
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        setCheckStatus({
          kind: 'ok',
          latencyMs,
          message: `已获取 ${fetched.length} 个模型`,
        });
      } else {
        await testCustomProviderChat({
          protocol: meta.protocol,
          streamMode: 'auto',
          baseUrl: effectiveBaseUrl,
          apiKey: key,
          model: probeModel,
        });
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        setCheckStatus({ kind: 'ok', latencyMs });
      }
    } catch (err) {
      setCheckStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleRemoveKey = async () => {
    await removeKey(providerId);
    resetProvider(providerId);
    setCheckStatus({ kind: 'idle' });
  };

  const handleFetchModelsInModal = async () => {
    setModalFetchError(null);
    setModalFetchNotice(null);
    const typedKey = apiKeyInput.trim();
    if (!typedKey && !keyState.configured) {
      setModalFetchError('请先输入或保存 API 密钥后再拉取远程模型');
      return;
    }
    try {
      const key = typedKey || (await getApiKey(providerId));
      const hasBaseUrlOverride = Boolean(baseUrlOverride.trim());
      const fetched =
        hasBaseUrlOverride || !LISTABLE_PROVIDERS_FRONTEND.includes(providerId)
          ? await listCustomProviderModels({
              protocol: meta.protocol,
              baseUrl: effectiveBaseUrl,
              apiKey: key,
            })
          : await listProviderModels(providerId, key);
      setModelsIds(providerId, fetched);
      setModalFetchNotice(`成功同步 ${fetched.length} 个远程模型`);
    } catch (err) {
      setModalFetchError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddCustomModel = () => {
    const trimmed = newModelInput.trim();
    if (!trimmed) return;
    addProviderCustomModel(providerId, trimmed);
    if (hiddenSet.has(trimmed)) {
      toggleProviderModel(providerId, trimmed, true);
    }
    setNewModelInput('');
    setShowInlineAdd(false);
  };

  const handleHideOrRemoveModel = (modelId: string) => {
    if (customAddedSet.has(modelId)) {
      removeProviderCustomModel(providerId, modelId);
    } else {
      toggleProviderModel(providerId, modelId, false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Provider Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-base font-bold',
              meta.accentBg,
              meta.accentText,
              meta.accentBorder,
            )}
          >
            {meta.monogram}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold tracking-tight">{meta.label}</h3>
              <Badge variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                {PROTOCOL_LABELS[meta.protocol]}
              </Badge>
              <a
                href={meta.docsUrl}
                onClick={(e) => {
                  e.preventDefault();
                  void openExternalUrl(meta.docsUrl);
                }}
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-primary"
              >
                官方文档
                <ExternalLinkIcon className="size-3" />
              </a>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.description}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            {isEnabled ? '已启用' : '已停用'}
          </span>
          <Switch
            aria-label={`启用服务商 ${meta.label}`}
            checked={isEnabled}
            onCheckedChange={(checked) => toggleProviderEnabled(providerId, checked)}
          />
        </div>
      </div>

      {/* Card 1: API 密钥 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <KeyRoundIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">API 密钥</h4>
            {keyState.configured && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2Icon className="size-3 shrink-0" />
                已配置
              </span>
            )}
          </div>

          {checkStatus.kind === 'ok' && (
            <span
              data-testid="connectivity-ok-badge"
              className="claw-panel-enter inline-flex max-w-full items-center gap-1 truncate rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-400"
            >
              ✓ 连接正常 · {checkStatus.latencyMs}ms
              {checkStatus.message ? `（${checkStatus.message}）` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                keyState.configured && keyState.preview
                  ? `已保存 (${keyState.preview})，输入新密钥可覆盖`
                  : providerMeta.keyPlaceholder
              }
              aria-label={`${meta.label} API 密钥`}
              className="pr-9 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && apiKeyInput.trim()) {
                  e.preventDefault();
                  void handleSaveKey();
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={() => setShowKey((prev) => !prev)}
            >
              {showKey ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={keyState.saving || !apiKeyInput.trim()}
              onClick={() => void handleSaveKey()}
            >
              {keyState.saving && <Spinner size="sm" />}
              保存
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={checking || keyState.saving}
              onClick={() => void handleCheckConnection()}
            >
              {checking ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
              检测
            </Button>
          </div>
        </div>

        {/* Footer line */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {keyState.preview && (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {keyState.preview}
              </code>
            )}
            <a
              href={providerMeta.keyHelpUrl}
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(providerMeta.keyHelpUrl);
              }}
              className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-primary hover:underline"
            >
              获取密钥
              <ExternalLinkIcon className="size-3" />
            </a>
            {!keyState.metadataKnown && !keyState.loading && (
              <button
                type="button"
                onClick={() => void syncOne(providerId)}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <RefreshCwIcon className="size-3" />
                导入旧 Key
              </button>
            )}
          </div>

          {keyState.configured && (
            <button
              type="button"
              onClick={() => setConfirmClearKey(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground transition-colors hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              清除密钥
            </button>
          )}
        </div>

        {(checkStatus.kind === 'error' || keyState.error) && (
          <div
            role="alert"
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">
              {checkStatus.kind === 'error' ? checkStatus.message : keyState.error}
            </span>
          </div>
        )}
      </section>

      {/* Card 2: API 地址与协议 */}
      <section className="space-y-2.5 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <LinkIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">API 地址</h4>
          </div>
          {baseUrlOverride.trim() && (
            <button
              type="button"
              onClick={() => setProviderBaseUrlOverride(providerId, '')}
              className="shrink-0 whitespace-nowrap text-xs text-muted-foreground hover:text-primary"
            >
              恢复官方默认
            </button>
          )}
        </div>

        <Input
          value={baseUrlOverride}
          placeholder={meta.defaultBaseUrl}
          aria-label={`${meta.label} API 地址`}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
          onChange={(e) => setProviderBaseUrlOverride(providerId, e.target.value)}
        />
        <p
          data-testid="endpoint-preview"
          className="truncate font-mono text-[11px] text-muted-foreground"
        >
          预览：{endpointPreview}
        </p>
      </section>

      {/* Card 3: 模型列表 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <CpuIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">
              模型 ({activeModelIds.length})
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative min-w-[132px] flex-1 @[480px]:w-40 @[480px]:flex-none">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="筛选模型…"
                className="h-7 pl-7 text-xs"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              disabled={modelsLoading(providerId)}
              onClick={() => {
                setModalFetchError(null);
                setModalFetchNotice(null);
                setManageModalOpen(true);
                void handleFetchModelsInModal();
              }}
            >
              {modelsLoading(providerId) ? (
                <Spinner size="sm" />
              ) : (
                <RefreshCwIcon className="size-3" />
              )}
              获取模型
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              onClick={() => {
                setModalFetchError(null);
                setModalFetchNotice(null);
                setManageModalOpen(true);
              }}
            >
              <SlidersHorizontalIcon className="size-3" />
              管理
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              onClick={() => setShowInlineAdd((prev) => !prev)}
            >
              <PlusIcon className="size-3" />
              添加模型
            </Button>
          </div>
        </div>

        {showInlineAdd && (
          <div className="claw-panel-enter flex flex-wrap items-center gap-2 rounded-lg border bg-surface-subtle p-2.5">
            <Input
              value={newModelInput}
              onChange={(e) => setNewModelInput(e.target.value)}
              placeholder="输入 Model ID，例如 claude-opus-4-6"
              className="h-8 min-w-[160px] flex-1 bg-background font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomModel();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              className="h-8 shrink-0 whitespace-nowrap"
              disabled={!newModelInput.trim()}
              onClick={handleAddCustomModel}
            >
              确认添加
            </Button>
          </div>
        )}

        {groupedVisible.length === 0 ? (
          <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            暂无可见模型，点击右上角「管理」开启或拉取更多模型。
          </div>
        ) : (
          <div className="space-y-2.5">
            {groupedVisible.map((group) => {
              const collapsed = Boolean(collapsedFamilies[group.family]);
              return (
                <div key={group.family} className="overflow-hidden rounded-lg border">
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() =>
                      setCollapsedFamilies((prev) => ({
                        ...prev,
                        [group.family]: !prev[group.family],
                      }))
                    }
                    className="flex w-full items-center justify-between bg-surface-subtle/80 px-3 py-1.5 text-left transition-colors duration-150 hover:bg-muted/60"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground/85">
                      <ChevronDownIcon
                        className={cn(
                          'size-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                          collapsed ? '-rotate-90' : 'rotate-0',
                        )}
                      />
                      {group.family}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {group.models.length}
                    </span>
                  </button>

                  <div
                    className="claw-accordion"
                    data-open={collapsed ? 'false' : 'true'}
                  >
                    <div className="claw-accordion-inner">
                      <div className="divide-y bg-background">
                        {group.models.map((model) => {
                          const isDefault = defaultModel === model.id;
                          const isDefaultImage = defaultImageModel === model.id;
                          const isDefaultVideo = defaultVideoModel === model.id;
                          return (
                            <div
                              key={model.id}
                              className="flex items-center justify-between gap-3 px-3 py-2 transition-colors duration-150 hover:bg-muted/30"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-xs font-medium text-foreground">
                                    {model.label}
                                  </span>
                                  <ModelCapabilityBadges model={model} />
                                </div>
                                <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                  {model.id}
                                </p>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                {model.modality === 'chat' ? (
                                  isDefault ? (
                                    <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                      <StarIcon className="size-2.5 fill-current" />
                                      默认
                                    </Badge>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                      onClick={() => setDefaultModel(model.id)}
                                    >
                                      设为默认
                                    </Button>
                                  )
                                ) : model.modality === 'image' ? (
                                  isDefaultImage ? (
                                    <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                      <StarIcon className="size-2.5 fill-current" />
                                      默认生图
                                    </Badge>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                      onClick={() => setDefaultImageModel(model.id)}
                                    >
                                      设为默认生图
                                    </Button>
                                  )
                                ) : model.modality === 'video' ? (
                                  isDefaultVideo ? (
                                    <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                      <StarIcon className="size-2.5 fill-current" />
                                      默认生视频
                                    </Badge>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                      onClick={() => setDefaultVideoModel(model.id)}
                                    >
                                      设为默认生视频
                                    </Button>
                                  )
                                ) : null}
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`移除模型 ${model.id}`}
                                  className="size-6 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                                  onClick={() => handleHideOrRemoveModel(model.id)}
                                >
                                  <MinusIcon className="size-3.5" />
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ManageModelsModal
        open={manageModalOpen}
        onOpenChange={setManageModalOpen}
        providerName={meta.label}
        candidateIds={allCandidateIds}
        activeIds={activeModelSet}
        canFetchRemote
        fetchingRemote={modelsLoading(providerId)}
        fetchError={modalFetchError}
        fetchNotice={modalFetchNotice}
        onFetchRemote={handleFetchModelsInModal}
        onAddModel={(modelId) => {
          toggleProviderModel(providerId, modelId, true);
        }}
        onRemoveModel={(modelId) => handleHideOrRemoveModel(modelId)}
        onAddMany={(modelIds) => {
          for (const id of modelIds) {
            toggleProviderModel(providerId, id, true);
          }
        }}
        onRemoveMany={(modelIds) => {
          for (const id of modelIds) {
            handleHideOrRemoveModel(id);
          }
        }}
      />

      <ConfirmDialog
        open={confirmClearKey}
        onOpenChange={setConfirmClearKey}
        title={`清除 ${meta.label} API 密钥`}
        description="确认删除已保存的 API 密钥？删除后该平台将无法发起新请求。"
        confirmText="删除"
        destructive
        onConfirm={handleRemoveKey}
      />
    </div>
  );
}

// ── Local Runtime Detail Panel (Ollama / LM Studio) ──────────────────────────

function LocalRuntimeDetail({
  runtime,
  discovery,
  scanning,
  existingCustom,
  onRescan,
  onActivate,
  onOpenExisting,
}: {
  runtime: LocalModelRuntime;
  discovery: LocalModelDiscovery | null;
  scanning: boolean;
  existingCustom: CustomProvider | null;
  onRescan: () => Promise<void>;
  onActivate: (discovery: LocalModelDiscovery) => Promise<void>;
  onOpenExisting: (id: CustomProviderId) => void;
}) {
  const meta = LOCAL_RUNTIME_META[runtime];
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseUrl = discovery?.baseUrl ?? meta.defaultBaseUrl;
  const available = Boolean(discovery?.available);
  const detectedModels = discovery?.models ?? [];

  const handleActivate = async () => {
    setActivating(true);
    setError(null);
    try {
      await onActivate(
        discovery ?? {
          runtime,
          baseUrl,
          available: true,
          models: detectedModels,
        },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivating(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-sm font-bold',
              meta.accentBg,
              meta.accentText,
              meta.accentBorder,
            )}
          >
            {meta.monogram}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{meta.label}</h3>
              <Badge
                variant="outline"
                className={cn(
                  'shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]',
                  available
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'text-muted-foreground',
                )}
              >
                {available ? `运行中 · ${detectedModels.length} 个模型` : '未检测到服务'}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            disabled={scanning}
            onClick={() => void onRescan()}
          >
            {scanning ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
            重新探测
          </Button>
          {existingCustom ? (
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              onClick={() => onOpenExisting(existingCustom.id)}
            >
              管理已接入配置
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={!available || activating}
              onClick={() => void handleActivate()}
            >
              {activating && <Spinner size="sm" />}
              一键启用本地服务
            </Button>
          )}
        </div>
      </div>

      <section className="space-y-2 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <LinkIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">本机探测地址</h4>
        </div>
        <div className="rounded-md border bg-surface-subtle px-3 py-2 font-mono text-xs text-foreground">
          {baseUrl}
        </div>
        <p className="font-mono text-[11px] text-muted-foreground">
          预览：{buildEndpointPreview(baseUrl, 'openai-compatible')}
        </p>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CpuIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold tabular-nums">
              已探测模型 ({detectedModels.length})
            </h4>
          </div>
          <a
            href={meta.docsUrl}
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(meta.docsUrl);
            }}
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            安装指引
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>

        {detectedModels.length === 0 ? (
          <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            {scanning
              ? `正在扫描本机 ${meta.label} 端口…`
              : `未探测到运行中的 ${meta.label} 实例，启动后点击「重新探测」即可一键激活。`}
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {detectedModels.map((modelId) => (
              <div
                key={modelId}
                className="flex items-center justify-between px-3 py-2 text-xs"
              >
                <span className="font-mono font-medium">{modelId}</span>
                <Badge variant="secondary" className="text-[10px]">
                  本地离线
                </Badge>
              </div>
            ))}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
      </section>
    </div>
  );
}

// ── Custom Provider Detail Panel ─────────────────────────────────────────────

function CustomProviderDetail({
  provider,
  onDeleted,
  onDirtyChange,
  onKeyConfiguredChange,
}: {
  provider: CustomProvider;
  onDeleted: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onKeyConfiguredChange?: (providerId: string, configured: boolean) => void;
}) {
  const updateProvider = useCustomProvidersStore((s) => s.updateProvider);
  const removeProvider = useCustomProvidersStore((s) => s.removeProvider);
  const disabledProviders = useSettingsStore((s) => s.disabledProviders);
  const toggleProviderEnabled = useSettingsStore((s) => s.toggleProviderEnabled);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const defaultImageModel = useSettingsStore((s) => s.defaultImageModel);
  const setDefaultImageModel = useSettingsStore((s) => s.setDefaultImageModel);
  const defaultVideoModel = useSettingsStore((s) => s.defaultVideoModel);
  const setDefaultVideoModel = useSettingsStore((s) => s.setDefaultVideoModel);

  const [draft, setDraft] = useState<CustomProviderInput>({
    name: provider.name,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    modelIds: provider.modelIds,
    selectedModelId: provider.selectedModelId,
    supportsThinking: provider.supportsThinking,
    supportsTools: provider.supportsTools,
    streamMode: provider.streamMode,
  });

  useEffect(() => {
    setDraft({
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      modelIds: provider.modelIds,
      selectedModelId: provider.selectedModelId,
      supportsThinking: provider.supportsThinking,
      supportsTools: provider.supportsTools,
      streamMode: provider.streamMode,
    });
  }, [provider]);

  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus>({
    configured: false,
    preview: null,
    metadataKnown: false,
  });
  const [keyLoading, setKeyLoading] = useState(true);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);

  const probeSelectableModelIds = useMemo(() => {
    const chatIds = provider.modelIds.filter(
      (id) => inferModelModality(id) === 'chat',
    );
    return chatIds.length > 0 ? chatIds : provider.modelIds;
  }, [provider.modelIds]);

  const defaultProbeModelId = useMemo(() => {
    if (
      provider.selectedModelId &&
      probeSelectableModelIds.includes(provider.selectedModelId)
    ) {
      return provider.selectedModelId;
    }
    return probeSelectableModelIds[0] || '';
  }, [probeSelectableModelIds, provider.selectedModelId]);

  const [checking, setChecking] = useState(false);
  const [checkStatus, setCheckStatus] = useState<ConnectivityStatus>({ kind: 'idle' });
  const [probeModelId, setProbeModelId] = useState(defaultProbeModelId);
  const [modelCheckStates, setModelCheckStates] = useState<
    Record<string, { kind: 'checking' | 'ok' | 'error'; latencyMs?: number; message?: string }>
  >({});
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    setProbeModelId((prev) =>
      prev && probeSelectableModelIds.includes(prev) ? prev : defaultProbeModelId,
    );
  }, [defaultProbeModelId, probeSelectableModelIds, provider.id]);

  const [modelSearch, setModelSearch] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [newModelInput, setNewModelInput] = useState('');
  const [manageModalOpen, setManageModalOpen] = useState(false);
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [fetchingRemote, setFetchingRemote] = useState(false);
  const [modalFetchError, setModalFetchError] = useState<string | null>(null);
  const [modalFetchNotice, setModalFetchNotice] = useState<string | null>(null);
  const [collapsedFamilies, setCollapsedFamilies] = useState<Record<string, boolean>>(
    {},
  );
  const [confirmDeleteProvider, setConfirmDeleteProvider] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{
    kind: 'ok' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setShareFeedback(null);
  }, [provider.id]);

  useEffect(() => {
    if (!shareFeedback) return undefined;
    const timer = window.setTimeout(() => setShareFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [shareFeedback]);

  const handleCopyShareTemplate = async () => {
    try {
      const code = encodeProviderShareCode(provider);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setShareFeedback({
        kind: 'ok',
        message: '已复制无 Key 分享码，好友粘贴后仅需填写自己的密钥',
      });
    } catch (err) {
      setShareFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : '复制分享码失败，请重试',
      });
    }
  };

  // 使用 ref 持有外部回调，彻底隔离父组件函数引用变化，杜绝 effect 无限重渲染循环
  const onKeyConfiguredChangeRef = useRef(onKeyConfiguredChange);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const isMountedRef = useRef(true);

  useEffect(() => {
    onKeyConfiguredChangeRef.current = onKeyConfiguredChange;
  }, [onKeyConfiguredChange]);

  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refreshKeyStatus = useCallback(async () => {
    setKeyLoading(true);
    setKeyError(null);
    try {
      const status = await getApiKeyStatus(provider.id);
      if (!isMountedRef.current) return;
      setKeyStatus(status);
      onKeyConfiguredChangeRef.current?.(
        provider.id,
        isLocalLoopbackUrl(provider.baseUrl) || Boolean(status.configured),
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) {
        setKeyLoading(false);
      }
    }
  }, [provider.baseUrl, provider.id]);

  useEffect(() => {
    void refreshKeyStatus();
  }, [refreshKeyStatus]);

  const badgeStyle = getCustomProviderBadgeStyle(provider.name);
  const endpointPreview = useMemo(
    () => buildEndpointPreview(draft.baseUrl, draft.protocol),
    [draft.baseUrl, draft.protocol],
  );
  const formValidationError = useMemo(
    () => validateCustomProviderInput(draft),
    [draft],
  );
  const isMetaDirty =
    draft.name !== provider.name ||
    draft.baseUrl !== provider.baseUrl ||
    draft.protocol !== provider.protocol ||
    draft.streamMode !== provider.streamMode ||
    draft.supportsThinking !== provider.supportsThinking ||
    draft.supportsTools !== provider.supportsTools;

  useEffect(() => {
    onDirtyChangeRef.current?.(isMetaDirty);
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, [isMetaDirty]);

  const handleResetDraft = () => {
    setDraft({
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      modelIds: provider.modelIds,
      selectedModelId: provider.selectedModelId,
      supportsThinking: provider.supportsThinking,
      supportsTools: provider.supportsTools,
      streamMode: provider.streamMode,
    });
    setMetaError(null);
  };

  const activeModelSet = useMemo(() => new Set(provider.modelIds), [provider.modelIds]);
  const allCandidateIds = useMemo(
    () => uniqIds([...remoteModels, ...provider.modelIds]),
    [provider.modelIds, remoteModels],
  );

  const visibleEntries = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return provider.modelIds
      .map((id) =>
        inferModelEntry(id, {
          supportsThinking: provider.supportsThinking,
          supportsTools: provider.supportsTools,
        }),
      )
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.id.toLowerCase().includes(q) ||
          entry.label.toLowerCase().includes(q) ||
          entry.family.toLowerCase().includes(q)
        );
      });
  }, [modelSearch, provider.modelIds, provider.supportsThinking, provider.supportsTools]);

  const groupedVisible = useMemo(
    () => groupModelsByFamily(visibleEntries),
    [visibleEntries],
  );

  const syncPlaceholderWithDiscovered = useCallback(
    async (
      fetched: string[],
      verifiedModel?: string,
    ): Promise<{ syncedCount: number; replacedPlaceholder: boolean }> => {
      const uniqueFetched = uniqIds(fetched);
      if (uniqueFetched.length === 0) {
        return { syncedCount: 0, replacedPlaceholder: false };
      }
      setRemoteModels(uniqueFetched);

      const isPlaceholder = isDefaultPlaceholderModelList(provider.modelIds);
      const placeholderStillValid = provider.modelIds.some((id) =>
        uniqueFetched.includes(id),
      );

      if (isPlaceholder && !placeholderStillValid) {
        const autoSynced = selectAutoSyncModels(uniqueFetched, draft.protocol);
        const nextIds = verifiedModel
          ? uniqIds([verifiedModel, ...autoSynced])
          : autoSynced;
        const nextSelected =
          verifiedModel ??
          pickBestProbeModels(nextIds, draft.protocol, 1)[0] ??
          nextIds[0]!;
        await updateProvider(provider.id, {
          modelIds: nextIds,
          selectedModelId: nextSelected,
        });
        setProbeModelId(nextSelected);
        if (keyStatus.configured) {
          maybePromoteCustomProviderAsDefaultModel({
            ...provider,
            modelIds: nextIds,
            selectedModelId: nextSelected,
          });
        }
        return { syncedCount: nextIds.length, replacedPlaceholder: true };
      }

      if (verifiedModel) {
        const nextIds = uniqIds([...provider.modelIds, verifiedModel]);
        if (
          nextIds.length !== provider.modelIds.length ||
          provider.selectedModelId !== verifiedModel
        ) {
          await updateProvider(provider.id, {
            modelIds: nextIds,
            selectedModelId: verifiedModel,
          });
        }
        setProbeModelId(verifiedModel);
        if (keyStatus.configured) {
          maybePromoteCustomProviderAsDefaultModel({
            ...provider,
            modelIds: nextIds,
            selectedModelId: verifiedModel,
          });
        }
      }

      return { syncedCount: 0, replacedPlaceholder: false };
    },
    [draft.protocol, keyStatus.configured, provider, updateProvider],
  );

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      await setApiKey(provider.id, trimmed);
      setApiKeyInput('');
      await refreshKeyStatus();
      // 若当前仅包含新建占位模型，保存密钥后顺手拉取真实模型目录，避免后续检测命中不存在的占位模型
      if (isDefaultPlaceholderModelList(provider.modelIds)) {
        try {
          const fetched = await listCustomProviderModels({
            protocol: draft.protocol,
            baseUrl: draft.baseUrl,
            apiKey: trimmed,
          });
          if (fetched.length > 0) {
            await syncPlaceholderWithDiscovered(fetched);
          }
        } catch {
          // 静默回退，不干扰密钥保存成功体验
        }
      }
      const latestProvider =
        useCustomProvidersStore
          .getState()
          .providers.find((item) => item.id === provider.id) ?? provider;
      maybePromoteCustomProviderAsDefaultModel(latestProvider);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const handleSyncLegacyKey = async () => {
    setKeyLoading(true);
    setKeyError(null);
    try {
      const status = await syncApiKeyStatus(provider.id);
      if (!isMountedRef.current) return;
      setKeyStatus(status);
      onKeyConfiguredChangeRef.current?.(
        provider.id,
        isLocalLoopbackUrl(provider.baseUrl) || Boolean(status.configured),
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isMountedRef.current) {
        setKeyLoading(false);
      }
    }
  };

  const handleRemoveKey = async () => {
    setKeySaving(true);
    setKeyError(null);
    try {
      await deleteApiKey(provider.id);
      await refreshKeyStatus();
      setCheckStatus({ kind: 'idle' });
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const resolveActiveKey = useCallback(async (): Promise<string | null> => {
    const typedKey = apiKeyInput.trim();
    const isLocal = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(
      draft.baseUrl.trim(),
    );
    if (!typedKey && !keyStatus.configured && !isLocal) {
      return null;
    }
    return typedKey || (keyStatus.configured ? await getApiKey(provider.id) : 'local');
  }, [apiKeyInput, draft.baseUrl, keyStatus.configured, provider.id]);

  const handleCheckSingleModel = async (modelId: string) => {
    setModelCheckStates((prev) => ({
      ...prev,
      [modelId]: { kind: 'checking' },
    }));
    const startedAt = performance.now();
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setModelCheckStates((prev) => ({
          ...prev,
          [modelId]: { kind: 'error', message: '请先配置 API 密钥' },
        }));
        return;
      }
      await testCustomProviderChat({
        protocol: draft.protocol,
        streamMode: draft.streamMode,
        baseUrl: draft.baseUrl,
        apiKey: key,
        model: modelId,
      });
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setModelCheckStates((prev) => ({
        ...prev,
        [modelId]: { kind: 'ok', latencyMs },
      }));
      setProbeModelId(modelId);
      setCheckStatus({
        kind: 'ok',
        latencyMs,
        message: `模型 ${modelId}`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setModelCheckStates((prev) => ({
        ...prev,
        [modelId]: { kind: 'error', message },
      }));
    }
  };

  const handleCheckConnection = async () => {
    setChecking(true);
    setCheckStatus({ kind: 'idle' });
    const startedAt = performance.now();
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setCheckStatus({
          kind: 'error',
          message: '请先输入或保存 API 密钥后再检测连接',
        });
        return;
      }

      const initialModel = (
        probeModelId ||
        draft.selectedModelId ||
        provider.modelIds[0] ||
        ''
      ).trim();

      let primaryError: unknown = null;
      if (initialModel) {
        try {
          await testCustomProviderChat({
            protocol: draft.protocol,
            streamMode: draft.streamMode,
            baseUrl: draft.baseUrl,
            apiKey: key,
            model: initialModel,
          });
          const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
          setModelCheckStates((prev) => ({
            ...prev,
            [initialModel]: { kind: 'ok', latencyMs },
          }));
          setCheckStatus({
            kind: 'ok',
            latencyMs,
            message: `模型 ${initialModel}`,
          });
          return;
        } catch (err) {
          primaryError = err;
          setModelCheckStates((prev) => ({
            ...prev,
            [initialModel]: {
              kind: 'error',
              message: err instanceof Error ? err.message : String(err),
            },
          }));
          if (!isModelUnavailableError(err)) {
            throw err;
          }
        }
      }

      // 目标模型无可用渠道或为空时，自动拉取 /v1/models 寻找真实可用的对话模型完成自愈检测
      let discovered: string[] = [];
      try {
        discovered = uniqIds(
          await listCustomProviderModels({
            protocol: draft.protocol,
            baseUrl: draft.baseUrl,
            apiKey: key,
          }),
        );
      } catch (listErr) {
        if (primaryError) {
          const primaryMsg =
            primaryError instanceof Error ? primaryError.message : String(primaryError);
          throw new Error(
            `${primaryMsg}（尝试自动拉取模型目录也未成功，请在下方「管理 / 添加模型」填入该中转站真实存在的模型 ID 后重试）`,
          );
        }
        throw listErr;
      }

      if (discovered.length === 0) {
        if (primaryError) throw primaryError;
        const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
        setCheckStatus({ kind: 'ok', latencyMs });
        return;
      }

      const probeCandidates = pickBestProbeModels(discovered, draft.protocol, 3).filter(
        (id) => id !== initialModel,
      );
      let lastProbeErr: unknown = primaryError;
      const attempted: string[] = [];

      for (const candidate of probeCandidates) {
        attempted.push(candidate);
        const probeStarted = performance.now();
        try {
          await testCustomProviderChat({
            protocol: draft.protocol,
            streamMode: draft.streamMode,
            baseUrl: draft.baseUrl,
            apiKey: key,
            model: candidate,
          });
          const latencyMs = Math.max(1, Math.round(performance.now() - probeStarted));
          const syncRes = await syncPlaceholderWithDiscovered(discovered, candidate);
          setModelCheckStates((prev) => ({
            ...prev,
            [candidate]: { kind: 'ok', latencyMs },
          }));
          setCheckStatus({
            kind: 'ok',
            latencyMs,
            message: syncRes.replacedPlaceholder
              ? `已自动匹配 ${candidate} 并同步 ${syncRes.syncedCount} 个模型`
              : `已切换可用模型 ${candidate}`,
          });
          return;
        } catch (probeErr) {
          lastProbeErr = probeErr;
        }
      }

      // 至少 /v1/models 鉴权通过：同步替换掉失效占位模型，并给出明确可操作提示
      await syncPlaceholderWithDiscovered(discovered);
      const detailMsg =
        lastProbeErr instanceof Error ? lastProbeErr.message : String(lastProbeErr ?? '');
      setCheckStatus({
        kind: 'error',
        message: `API 密钥有效（已发现 ${discovered.length} 个远程模型），但对话探测失败${attempted.length > 0 ? `（已尝试 ${attempted.join(' / ')}）` : ''}：${detailMsg}。建议切换「接口协议」或在下方模型列表中点击单模型检测。`,
      });
    } catch (err) {
      setCheckStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleSaveMeta = async () => {
    if (formValidationError) {
      setMetaError(formValidationError);
      return;
    }
    setSavingMeta(true);
    setMetaError(null);
    try {
      await updateProvider(provider.id, {
        name: draft.name,
        baseUrl: draft.baseUrl,
        protocol: draft.protocol,
        streamMode: draft.streamMode,
        supportsThinking: draft.supportsThinking,
        supportsTools: draft.supportsTools,
      });
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleAddModelIds = async (idsToAdd: string[]) => {
    // 若当前仅残留新建占位模型且不在远程可用目录中，添加真实模型时顺手清理失效占位项
    const shouldDropStalePlaceholder =
      isDefaultPlaceholderModelList(provider.modelIds) &&
      remoteModels.length > 0 &&
      !provider.modelIds.some((id) => remoteModels.includes(id));
    const baseIds = shouldDropStalePlaceholder ? [] : provider.modelIds;
    const nextIds = uniqIds([...baseIds, ...idsToAdd]);
    const nextSelected =
      provider.selectedModelId && nextIds.includes(provider.selectedModelId)
        ? provider.selectedModelId
        : pickBestProbeModels(nextIds, draft.protocol, 1)[0] ?? nextIds[0] ?? '';
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleRemoveModelId = async (modelId: string) => {
    if (provider.modelIds.length <= 1) {
      const msg = '至少保留一个模型，无法移除最后一个模型';
      setMetaError(msg);
      throw new Error(msg);
    }
    const nextIds = provider.modelIds.filter((id) => id !== modelId);
    const nextSelected =
      provider.selectedModelId === modelId
        ? nextIds[0] ?? ''
        : provider.selectedModelId;
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleRemoveModelIds = async (idsToRemove: string[]) => {
    const removeSet = new Set(idsToRemove);
    const nextIds = provider.modelIds.filter((id) => !removeSet.has(id));
    if (nextIds.length === 0) {
      const msg = '至少保留一个模型，无法移除最后一个模型';
      setMetaError(msg);
      throw new Error(msg);
    }
    const nextSelected = nextIds.includes(provider.selectedModelId)
      ? provider.selectedModelId
      : nextIds[0]!;
    await updateProvider(provider.id, {
      modelIds: nextIds,
      selectedModelId: nextSelected,
    });
  };

  const handleFetchRemoteModels = async () => {
    setFetchingRemote(true);
    setModalFetchError(null);
    setModalFetchNotice(null);
    try {
      const key = await resolveActiveKey();
      if (!key) {
        setModalFetchError('请先输入或保存 API 密钥后再拉取远程模型');
        return;
      }
      const fetched = await listCustomProviderModels({
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        apiKey: key,
      });
      const unique = uniqIds(fetched);
      setRemoteModels(unique);
      setModalFetchNotice(`已从接口拉取 ${unique.length} 个模型`);
    } catch (err) {
      setModalFetchError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingRemote(false);
    }
  };

  const handleOpenManageModal = (forceFetch = false) => {
    setModalFetchError(null);
    setModalFetchNotice(null);
    setManageModalOpen(true);
    const hasKeyOrLocal =
      Boolean(apiKeyInput.trim()) ||
      keyStatus.configured ||
      /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(draft.baseUrl.trim());
    if (hasKeyOrLocal && (forceFetch || remoteModels.length === 0)) {
      void handleFetchRemoteModels();
    }
  };

  const handleDeleteProvider = async () => {
    await removeProvider(provider.id);
    onDeleted();
  };

  const customModelPrefix = `custom-model:${provider.id.slice('custom:'.length)}:`;
  const preferredDefaultChatModel =
    probeSelectableModelIds[0] || provider.selectedModelId;
  const isEffectivelyEnabled =
    provider.enabled && !disabledProviders.includes(provider.id);
  const canActivateAsDefault =
    isEffectivelyEnabled &&
    keyStatus.configured &&
    !defaultModel.startsWith(customModelPrefix) &&
    Boolean(preferredDefaultChatModel);

  const handleActivateAsDefault = () => {
    if (!preferredDefaultChatModel) return;
    setDefaultModel(makeCustomModelId(provider.id, preferredDefaultChatModel));
    if (provider.selectedModelId !== preferredDefaultChatModel) {
      void updateProvider(provider.id, {
        selectedModelId: preferredDefaultChatModel,
      }).catch(() => undefined);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-sm font-bold',
              badgeStyle.bg,
              badgeStyle.text,
              badgeStyle.border,
            )}
          >
            {getProviderMonogram(provider.name)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold tracking-tight">{provider.name}</h3>
              <Badge variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                {PROTOCOL_LABELS[provider.protocol]}
              </Badge>
              <Badge variant="outline" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                自定义
              </Badge>
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
              {provider.baseUrl}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
            onClick={() => void handleCopyShareTemplate()}
          >
            {shareFeedback?.kind === 'ok' ? (
              <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Share2Icon className="size-3.5" />
            )}
            分享模板
          </Button>
          <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
            {isEffectivelyEnabled ? '已启用' : '已停用'}
          </span>
          <Switch
            aria-label={`启用服务商 ${provider.name}`}
            checked={isEffectivelyEnabled}
            onCheckedChange={(enabled) => {
              toggleProviderEnabled(provider.id, enabled);
              void updateProvider(provider.id, { enabled }).catch((err: unknown) => {
                setMetaError(err instanceof Error ? err.message : String(err));
              });
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`删除服务商 ${provider.name}`}
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setConfirmDeleteProvider(true)}
          >
            <Trash2Icon className="size-4" />
          </Button>
        </div>
      </div>

      {shareFeedback && (
        <div
          role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
          data-testid="provider-share-toast"
          className={cn(
            'claw-panel-enter flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium',
            shareFeedback.kind === 'ok'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300',
          )}
        >
          {shareFeedback.kind === 'ok' ? (
            <CheckCircle2Icon className="size-3.5 shrink-0" />
          ) : (
            <XCircleIcon className="size-3.5 shrink-0" />
          )}
          <span>{shareFeedback.message}</span>
        </div>
      )}

      {isMetaDirty && (
        <div
          role="status"
          data-testid="unsaved-provider-meta-banner"
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300"
        >
          <span className="min-w-0 flex-1 font-medium">
            有未保存的连接配置修改（名称 / Base URL / 协议 / 流式模式 / 能力开关），请点击「保存配置」生效，避免切走后丢失。
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2 text-xs"
              onClick={handleResetDraft}
            >
              还原
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              disabled={savingMeta || Boolean(formValidationError)}
              onClick={() => void handleSaveMeta()}
            >
              {savingMeta && <Spinner size="sm" />}
              保存配置
            </Button>
          </div>
        </div>
      )}

      {canActivateAsDefault && (
        <div
          data-testid="activate-custom-default-bar"
          className="claw-panel-enter flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/6 px-3.5 py-2.5 text-xs"
        >
          <div className="min-w-0 flex-1 text-foreground/90">
            <span className="font-medium text-primary">平台已就绪</span>
            <span className="mx-1.5 text-muted-foreground">·</span>
            <span className="text-muted-foreground">
              当前默认对话尚未使用「{provider.name}」，首选模型{' '}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                {preferredDefaultChatModel}
              </code>
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            className="h-7 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
            onClick={handleActivateAsDefault}
          >
            <StarIcon className="size-3" />
            设为当前默认对话平台
          </Button>
        </div>
      )}

      {/* Card 1: API 密钥 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <KeyRoundIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">API 密钥</h4>
            {keyStatus.configured && (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2Icon className="size-3 shrink-0" />
                已配置
              </span>
            )}
          </div>

          {checkStatus.kind === 'ok' && (
            <span
              data-testid="connectivity-ok-badge"
              className="claw-panel-enter inline-flex max-w-full items-center gap-1 truncate rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-xs font-medium text-emerald-700 tabular-nums dark:text-emerald-400"
              title={
                checkStatus.message
                  ? `连接正常 · ${checkStatus.latencyMs}ms（${checkStatus.message}）`
                  : undefined
              }
            >
              ✓ 连接正常 · {checkStatus.latencyMs}ms
              {checkStatus.message ? `（${checkStatus.message}）` : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Input
              type={showKey ? 'text' : 'password'}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                keyStatus.configured && keyStatus.preview
                  ? `已保存 (${keyStatus.preview})，输入新密钥可覆盖`
                  : '输入 API 密钥（本地服务可留空）'
              }
              aria-label={`${provider.name} API 密钥`}
              className="pr-9 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && apiKeyInput.trim()) {
                  e.preventDefault();
                  void handleSaveKey();
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
              onClick={() => setShowKey((prev) => !prev)}
            >
              {showKey ? (
                <EyeOffIcon className="size-3.5" />
              ) : (
                <EyeIcon className="size-3.5" />
              )}
            </Button>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={keySaving || !apiKeyInput.trim()}
              onClick={() => void handleSaveKey()}
            >
              {keySaving && <Spinner size="sm" />}
              保存
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={checking || keySaving}
              onClick={() => void handleCheckConnection()}
            >
              {checking ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
              检测
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            {keyStatus.preview && (
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {keyStatus.preview}
              </code>
            )}
            {probeSelectableModelIds.length > 0 && (
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
                  检测模型
                </span>
                <Select
                  value={
                    probeModelId && probeSelectableModelIds.includes(probeModelId)
                      ? probeModelId
                      : probeSelectableModelIds[0] || ''
                  }
                  onValueChange={(value) => setProbeModelId(value)}
                >
                  <SelectTrigger
                    aria-label="选择检测模型"
                    className="h-6 max-w-48 gap-1 px-2 font-mono text-[11px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {probeSelectableModelIds.map((id) => (
                      <SelectItem key={id} value={id} className="font-mono text-xs">
                        {id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {!keyStatus.metadataKnown && !keyLoading && (
              <button
                type="button"
                onClick={() => void handleSyncLegacyKey()}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/15 dark:text-amber-300"
              >
                <RefreshCwIcon className="size-3" />
                导入旧 Key
              </button>
            )}
          </div>

          {keyStatus.configured && (
            <button
              type="button"
              onClick={() => setConfirmClearKey(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2Icon className="size-3" />
              清除密钥
            </button>
          )}
        </div>

        {(checkStatus.kind === 'error' || keyError) && (
          <div
            role="alert"
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">
              {checkStatus.kind === 'error' ? checkStatus.message : keyError}
            </span>
          </div>
        )}
      </section>

      {/* Card 2: API 地址与协议 */}
      <section
        className={cn(
          'space-y-3 rounded-xl border bg-card p-4 shadow-2xs transition-colors',
          isMetaDirty && 'border-amber-500/45',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <LinkIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold">API 地址与协议</h4>
            {isMetaDirty && (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
              >
                未保存
              </Badge>
            )}
          </div>
          {isMetaDirty && (
            <div className="claw-panel-enter flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 whitespace-nowrap px-2 text-xs"
                onClick={handleResetDraft}
              >
                还原
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
                disabled={savingMeta || Boolean(formValidationError)}
                onClick={() => void handleSaveMeta()}
              >
                {savingMeta && <Spinner size="sm" />}
                保存配置
              </Button>
            </div>
          )}
        </div>

        <div className="grid gap-3 @[480px]:grid-cols-3">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="custom-detail-name" className="text-xs text-muted-foreground">
              服务商名称
            </Label>
            <Input
              id="custom-detail-name"
              value={draft.name}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, name: e.target.value }));
                setMetaError(null);
              }}
              className="h-8 text-xs"
            />
          </div>
          <div className="min-w-0 space-y-1 @[480px]:col-span-2">
            <Label htmlFor="custom-detail-url" className="text-xs text-muted-foreground">
              API Base URL
            </Label>
            <Input
              id="custom-detail-url"
              value={draft.baseUrl}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                setMetaError(null);
              }}
              className="h-8 font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>

        <p
          data-testid="endpoint-preview"
          className="truncate font-mono text-[11px] text-muted-foreground"
        >
          预览：{endpointPreview}
        </p>

        {/* Compact responsive protocol / stream / capabilities grid */}
        <div className="grid grid-cols-2 gap-2.5 border-t pt-3 @[560px]:grid-cols-4">
          <div className="min-w-0 space-y-1">
            <Label className="text-[11px] whitespace-nowrap text-muted-foreground">
              接口协议
            </Label>
            <Select
              value={draft.protocol}
              onValueChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  protocol: v as CustomProviderProtocol,
                }))
              }
            >
              <SelectTrigger className="h-8 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(PROTOCOL_LABELS) as CustomProviderProtocol[]).map((p) => (
                  <SelectItem key={p} value={p}>
                    {PROTOCOL_LABELS[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="min-w-0 space-y-1">
            <Label className="text-[11px] whitespace-nowrap text-muted-foreground">
              流式模式
            </Label>
            <Select
              value={draft.streamMode}
              onValueChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  streamMode: v as CustomProviderStreamMode,
                }))
              }
            >
              <SelectTrigger className="h-8 w-full min-w-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(STREAM_MODE_LABELS) as CustomProviderStreamMode[]).map(
                  (mode) => (
                    <SelectItem key={mode} value={mode}>
                      {STREAM_MODE_LABELS[mode]}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="flex h-8 min-w-0 items-center justify-between gap-2 self-end rounded-md border bg-surface-subtle/60 px-2.5 py-1.5">
            <Label className="shrink-0 whitespace-nowrap text-xs">支持思考</Label>
            <Switch
              checked={draft.supportsThinking}
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, supportsThinking: checked }))
              }
            />
          </div>

          <div className="flex h-8 min-w-0 items-center justify-between gap-2 self-end rounded-md border bg-surface-subtle/60 px-2.5 py-1.5">
            <Label className="shrink-0 whitespace-nowrap text-xs">支持工具</Label>
            <Switch
              checked={draft.supportsTools}
              onCheckedChange={(checked) =>
                setDraft((prev) => ({ ...prev, supportsTools: checked }))
              }
            />
          </div>
        </div>

        {(metaError || formValidationError) && (
          <p className="text-xs text-destructive">{metaError ?? formValidationError}</p>
        )}
      </section>

      {/* Card 3: 模型列表 */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex shrink-0 items-center gap-2">
            <CpuIcon className="size-4 shrink-0 text-primary" />
            <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">
              模型 ({provider.modelIds.length})
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="relative min-w-[132px] flex-1 @[480px]:w-40 @[480px]:flex-none">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="筛选模型…"
                className="h-7 pl-7 text-xs"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              disabled={fetchingRemote}
              onClick={() => handleOpenManageModal(true)}
            >
              {fetchingRemote ? (
                <Spinner size="sm" />
              ) : (
                <RefreshCwIcon className="size-3" />
              )}
              获取模型
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              onClick={() => handleOpenManageModal(false)}
            >
              <SlidersHorizontalIcon className="size-3" />
              管理
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
              onClick={() => setShowInlineAdd((prev) => !prev)}
            >
              <PlusIcon className="size-3" />
              添加模型
            </Button>
          </div>
        </div>

        {showInlineAdd && (
          <div className="claw-panel-enter flex flex-wrap items-center gap-2 rounded-lg border bg-surface-subtle p-2.5">
            <Input
              value={newModelInput}
              onChange={(e) => setNewModelInput(e.target.value)}
              placeholder="输入 Model ID，例如 gpt-4o"
              className="h-8 min-w-[160px] flex-1 bg-background font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newModelInput.trim()) {
                  e.preventDefault();
                  void handleAddModelIds([newModelInput.trim()]).then(() => {
                    setNewModelInput('');
                    setShowInlineAdd(false);
                  });
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              className="h-8 shrink-0 whitespace-nowrap"
              disabled={!newModelInput.trim()}
              onClick={() =>
                void handleAddModelIds([newModelInput.trim()]).then(() => {
                  setNewModelInput('');
                  setShowInlineAdd(false);
                })
              }
            >
              确认添加
            </Button>
          </div>
        )}

        {groupedVisible.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            <span>
              {modelSearch.trim()
                ? `未找到匹配「${modelSearch.trim()}」的模型`
                : '暂无可用模型，点击右上角「获取模型」或「添加模型」配置。'}
            </span>
            {modelSearch.trim() && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => setModelSearch('')}
              >
                清空搜索
              </Button>
            )}
          </div>
        ) : (
        <div className="space-y-2.5">
          {groupedVisible.map((group) => {
            const collapsed = Boolean(collapsedFamilies[group.family]);
            return (
              <div key={group.family} className="overflow-hidden rounded-lg border">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() =>
                    setCollapsedFamilies((prev) => ({
                      ...prev,
                      [group.family]: !prev[group.family],
                    }))
                  }
                  className="flex w-full items-center justify-between bg-surface-subtle/80 px-3 py-1.5 text-left transition-colors duration-150 hover:bg-muted/60"
                >
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground/85">
                    <ChevronDownIcon
                      className={cn(
                        'size-3.5 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                        collapsed ? '-rotate-90' : 'rotate-0',
                      )}
                    />
                    {group.family}
                  </span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {group.models.length}
                  </span>
                </button>

                <div
                  className="claw-accordion"
                  data-open={collapsed ? 'false' : 'true'}
                >
                  <div className="claw-accordion-inner">
                    <div className="divide-y bg-background">
                      {group.models.map((model) => {
                        const customModelId = makeCustomModelId(provider.id, model.id);
                        const isDefault = defaultModel === customModelId;
                        const isDefaultImage = defaultImageModel === model.id;
                        const isDefaultVideo = defaultVideoModel === model.id;
                        const isChat = model.modality === 'chat';
                        return (
                          <div
                            key={model.id}
                            data-testid={`model-row-${model.id}`}
                            className="flex items-center justify-between gap-3 px-3 py-2 transition-colors duration-150 hover:bg-muted/30"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-foreground">
                                  {model.label}
                                </span>
                                <ModelCapabilityBadges model={model} />
                              </div>
                              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                {model.id}
                              </p>
                            </div>

                            <div className="flex shrink-0 items-center gap-1.5">
                              {isChat && modelCheckStates[model.id]?.kind === 'ok' && (
                                <span className="claw-panel-enter shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 tabular-nums dark:text-emerald-400">
                                  ✓ {modelCheckStates[model.id]?.latencyMs}ms
                                </span>
                              )}
                              {isChat && modelCheckStates[model.id]?.kind === 'error' && (
                                <span
                                  title={modelCheckStates[model.id]?.message}
                                  className="claw-panel-enter shrink-0 whitespace-nowrap rounded-full border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:text-rose-300"
                                >
                                  不可用
                                </span>
                              )}
                              {isChat && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`检测模型 ${model.id}`}
                                  title="检测此模型连通性"
                                  disabled={modelCheckStates[model.id]?.kind === 'checking'}
                                  className="size-6 shrink-0 text-muted-foreground hover:bg-primary/10 hover:text-primary"
                                  onClick={() => void handleCheckSingleModel(model.id)}
                                >
                                  {modelCheckStates[model.id]?.kind === 'checking' ? (
                                    <Spinner size="sm" />
                                  ) : (
                                    <PlayIcon className="size-3" />
                                  )}
                                </Button>
                              )}
                              {isChat ? (
                                isDefault ? (
                                  <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                    <StarIcon className="size-2.5 fill-current" />
                                    默认
                                  </Badge>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                    onClick={() => {
                                      setDefaultModel(customModelId);
                                      void updateProvider(provider.id, {
                                        selectedModelId: model.id,
                                      }).catch(() => undefined);
                                    }}
                                  >
                                    设为默认
                                  </Button>
                                )
                              ) : model.modality === 'image' ? (
                                isDefaultImage ? (
                                  <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                    <StarIcon className="size-2.5 fill-current" />
                                    默认生图
                                  </Badge>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                    onClick={() => setDefaultImageModel(model.id)}
                                  >
                                    设为默认生图
                                  </Button>
                                )
                              ) : model.modality === 'video' ? (
                                isDefaultVideo ? (
                                  <Badge className="shrink-0 gap-1 whitespace-nowrap px-2 py-0.5 text-[10px]">
                                    <StarIcon className="size-2.5 fill-current" />
                                    默认生视频
                                  </Badge>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 shrink-0 whitespace-nowrap px-2 text-[11px] text-muted-foreground hover:text-primary"
                                    onClick={() => setDefaultVideoModel(model.id)}
                                  >
                                    设为默认生视频
                                  </Button>
                                )
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`移除模型 ${model.id}`}
                                disabled={provider.modelIds.length <= 1}
                                className="size-6 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                                onClick={() => {
                                  void handleRemoveModelId(model.id).catch(() => undefined);
                                }}
                              >
                                <MinusIcon className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        )}
      </section>

      <ManageModelsModal
        open={manageModalOpen}
        onOpenChange={setManageModalOpen}
        providerName={provider.name}
        candidateIds={allCandidateIds}
        activeIds={activeModelSet}
        canFetchRemote
        fetchingRemote={fetchingRemote}
        fetchError={modalFetchError}
        fetchNotice={modalFetchNotice}
        onFetchRemote={handleFetchRemoteModels}
        onAddModel={(modelId) => handleAddModelIds([modelId])}
        onRemoveModel={(modelId) => handleRemoveModelId(modelId)}
        onAddMany={(modelIds) => handleAddModelIds(modelIds)}
        onRemoveMany={(modelIds) => handleRemoveModelIds(modelIds)}
        minActiveCount={1}
        defaultSupportsThinking={provider.supportsThinking}
        defaultSupportsTools={provider.supportsTools}
      />

      <ConfirmDialog
        open={confirmClearKey}
        onOpenChange={setConfirmClearKey}
        title={`清除「${provider.name}」API 密钥`}
        description="确认删除已保存的本机 API 密钥？"
        confirmText="删除"
        destructive
        onConfirm={handleRemoveKey}
      />

      <ConfirmDialog
        open={confirmDeleteProvider}
        onOpenChange={setConfirmDeleteProvider}
        title={`删除服务商「${provider.name}」`}
        description="将同时删除该服务商配置与已保存的本机 API 密钥，此操作不可撤销。"
        confirmText="删除"
        destructive
        onConfirm={handleDeleteProvider}
      />
    </div>
  );
}
