import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ListIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';

import { useSettings } from '@/hooks/useSettings';
import { useSettingsStore } from '@/stores/settings';
import {
  normalizeBaseUrl,
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import { getApiKeyStatus } from '@/lib/keyring';
import { discoverLocalModels } from '@/lib/workstation';
import {
  ALL_PROVIDER_IDS,
  isCustomProviderId,
  isStaticProviderId,
  type CustomProviderId,
} from '@/types/providers';
import type { LocalModelDiscovery, LocalModelRuntime } from '@/types/workstation';
import { cn } from '@/lib/utils';
import {
  BUILTIN_PROVIDER_META,
  LOCAL_RUNTIME_META,
  getCustomProviderBadgeStyle,
  getProviderMonogram,
} from '@/components/settings/providerCatalog';
import { AddProviderModal } from '@/components/settings/AddProviderModal';
import { BuiltinProviderDetail } from '@/components/settings/providers/BuiltinProviderDetail';
import { CustomProviderDetail } from '@/components/settings/providers/CustomProviderDetail';
import { LocalRuntimeDetail } from '@/components/settings/providers/LocalRuntimeDetail';
import {
  LOCAL_RUNTIMES,
  isLocalLoopbackUrl,
  isLocalSelection,
  uniqIds,
  type SelectionId,
} from '@/components/settings/providers/shared';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';

/** 模型服务商统一配置面板（内置平台 + 本地运行时 + 自定义服务商）。 */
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
  const [pendingSelection, setPendingSelection] = useState<SelectionId | null>(
    null,
  );

  const [localDiscoveries, setLocalDiscoveries] = useState<
    LocalModelDiscovery[]
  >([]);
  const [scanningLocal, setScanningLocal] = useState(false);

  useEffect(() => {
    if (!customHydrated) void hydrateCustom();
  }, [customHydrated, hydrateCustom]);

  // 同步全部自定义服务商的密钥配置状态，确保侧栏徽章同时校验 enabled && configured
  useEffect(() => {
    if (customProviders.length === 0) {
      setCustomKeyConfigured((prev) =>
        Object.keys(prev).length === 0 ? prev : {},
      );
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
          meta.label.toLowerCase().includes(q) ||
          runtime.toLowerCase().includes(q)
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
      const existing = customByNormalizedUrl.get(
        normalizeBaseUrl(discovery.baseUrl),
      );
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
    if (isStaticProviderId(selectedId)) {
      return BUILTIN_PROVIDER_META[selectedId].label;
    }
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
                  const isEnabled =
                    provider.enabled && !disabledSet.has(provider.id);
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
                  runtime={
                    selectedId.slice('local:'.length) as LocalModelRuntime
                  }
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
                            selectedId.slice(
                              'local:'.length,
                            ) as LocalModelRuntime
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
