import { useEffect, useMemo, useState } from 'react';
import {
  AudioLinesIcon,
  BrainIcon,
  CheckIcon,
  DatabaseIcon,
  EyeIcon,
  FilmIcon,
  ImageIcon,
  MinusIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  WrenchIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import {
  groupModelsByFamily,
  inferModelEntry,
  type ProviderModelEntry,
} from '@/components/settings/providerCatalog';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

type ModelFilterChip = 'all' | 'reasoning' | 'vision' | 'image' | 'video' | 'added';

const FILTER_CHIPS: ReadonlyArray<{ id: ModelFilterChip; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'reasoning', label: '推理' },
  { id: 'vision', label: '视觉' },
  { id: 'image', label: '生图' },
  { id: 'video', label: '生视频' },
  { id: 'added', label: '已添加' },
];

interface ManageModelsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  providerName: string;
  /** 全部候选模型 ID（静态注册表 ∪ 动态拉取 ∪ 已添加） */
  candidateIds: readonly string[];
  /** 当前已启用/已添加的模型 ID 集合 */
  activeIds: ReadonlySet<string>;
  /** 是否支持远程拉取 /v1/models */
  canFetchRemote?: boolean;
  fetchingRemote?: boolean;
  fetchError?: string | null;
  fetchNotice?: string | null;
  onFetchRemote?: () => Promise<void>;
  onAddModel: (modelId: string) => void | Promise<void>;
  onRemoveModel: (modelId: string) => void | Promise<void>;
  onAddMany?: (modelIds: string[]) => void | Promise<void>;
  onRemoveMany?: (modelIds: string[]) => void | Promise<void>;
  /** 最少需保留的已启用模型数量（自定义服务商为 1，内置平台为 0） */
  minActiveCount?: number;
  defaultSupportsThinking?: boolean;
  defaultSupportsTools?: boolean;
}

export function ManageModelsModal({
  open,
  onOpenChange,
  providerName,
  candidateIds,
  activeIds,
  canFetchRemote = true,
  fetchingRemote = false,
  fetchError,
  fetchNotice,
  onFetchRemote,
  onAddModel,
  onRemoveModel,
  onAddMany,
  onRemoveMany,
  minActiveCount = 0,
  defaultSupportsThinking = false,
  defaultSupportsTools = true,
}: ManageModelsModalProps) {
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<ModelFilterChip>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusyKey, setBulkBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // 打开弹窗或切换服务商时重置搜索词、筛选芯片与局部提示态
  useEffect(() => {
    setQuery('');
    setChip('all');
    setBusyId(null);
    setBulkBusyKey(null);
    setActionError(null);
    setActionNotice(null);
  }, [open, providerName]);

  const entries = useMemo<ProviderModelEntry[]>(() => {
    const uniq = Array.from(new Set([...candidateIds, ...activeIds]));
    return uniq.map((id) =>
      inferModelEntry(id, {
        supportsThinking: defaultSupportsThinking,
        supportsTools: defaultSupportsTools,
      }),
    );
  }, [activeIds, candidateIds, defaultSupportsThinking, defaultSupportsTools]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((item) => {
      if (chip === 'reasoning' && !item.supportsThinking) return false;
      if (chip === 'vision' && !item.supportsVision) return false;
      if (chip === 'image' && item.modality !== 'image') return false;
      if (chip === 'video' && item.modality !== 'video') return false;
      if (chip === 'added' && !activeIds.has(item.id)) return false;
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.family.toLowerCase().includes(q)
      );
    });
  }, [activeIds, chip, entries, query]);

  const grouped = useMemo(() => groupModelsByFamily(filtered), [filtered]);

  const unaddedFilteredIds = useMemo(
    () => filtered.filter((item) => !activeIds.has(item.id)).map((item) => item.id),
    [activeIds, filtered],
  );

  const addedFilteredIds = useMemo(
    () => filtered.filter((item) => activeIds.has(item.id)).map((item) => item.id),
    [activeIds, filtered],
  );

  const handleToggle = async (modelId: string, currentlyActive: boolean) => {
    setActionError(null);
    setActionNotice(null);
    if (currentlyActive && minActiveCount > 0 && activeIds.size <= minActiveCount) {
      setActionError('至少保留一个模型，无法移除最后一个模型');
      return;
    }
    setBusyId(modelId);
    try {
      if (currentlyActive) {
        await onRemoveModel(modelId);
      } else {
        await onAddModel(modelId);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const executeAddIds = async (ids: string[], key: string) => {
    if (ids.length === 0) return;
    setActionError(null);
    setActionNotice(null);
    setBulkBusyKey(key);
    try {
      if (onAddMany) {
        await onAddMany(ids);
      } else {
        for (const id of ids) {
          await onAddModel(id);
        }
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBulkBusyKey(null);
    }
  };

  const executeRemoveIds = async (ids: string[], key: string) => {
    if (ids.length === 0) return;
    setActionError(null);
    setActionNotice(null);

    const maxRemovable =
      minActiveCount > 0
        ? Math.max(0, activeIds.size - minActiveCount)
        : ids.length;
    if (maxRemovable === 0) {
      setActionError('至少保留一个模型，无法移除最后一个模型');
      return;
    }

    const toRemove = ids.slice(0, maxRemovable);
    const preservedMinimum = toRemove.length < ids.length;

    setBulkBusyKey(key);
    try {
      if (onRemoveMany) {
        await onRemoveMany(toRemove);
      } else {
        for (const id of toRemove) {
          await onRemoveModel(id);
        }
      }
      if (preservedMinimum) {
        setActionNotice(
          `已移除 ${toRemove.length} 个模型，并自动保留最后 ${minActiveCount} 个模型`,
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBulkBusyKey(null);
    }
  };

  const displayError = actionError ?? fetchError;
  const displayNotice = actionNotice ?? fetchNotice;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[80vh] flex-col gap-3 overflow-hidden sm:max-w-2xl"
        data-testid="manage-models-modal"
      >
        <DialogHeader>
          <DialogTitle className="text-base">{providerName} · 管理模型</DialogTitle>
          <DialogDescription>
            拉取服务端可用模型目录，按能力筛选并一键加入或移出模型选择器。
          </DialogDescription>
        </DialogHeader>

        {/* Search + Pull Remote */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模型 ID 或系列名称…"
              className="h-8 pl-8 text-xs"
            />
          </div>
          {canFetchRemote && onFetchRemote && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void onFetchRemote()}
              disabled={fetchingRemote}
            >
              {fetchingRemote ? (
                <Spinner size="sm" />
              ) : (
                <RefreshCwIcon className="size-3.5" />
              )}
              拉取最新模型
            </Button>
          )}
        </div>

        {/* Category Filter Chips + Bulk Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_CHIPS.map((item) => {
              const selected = chip === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setChip(item.id)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
                    selected
                      ? 'border-primary/40 bg-primary/10 text-primary'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                  )}
                >
                  {item.label}
                  {item.id === 'added' && (
                    <span className="ml-1 tabular-nums opacity-80">
                      {activeIds.size}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              显示 {filtered.length} / {entries.length}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={unaddedFilteredIds.length === 0 || bulkBusyKey !== null}
              onClick={() => void executeAddIds(unaddedFilteredIds, 'add-all')}
            >
              {bulkBusyKey === 'add-all' ? (
                <Spinner size="sm" />
              ) : (
                <CheckIcon className="size-3" />
              )}
              添加全部筛选结果
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs text-muted-foreground hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
              disabled={addedFilteredIds.length === 0 || bulkBusyKey !== null}
              onClick={() => void executeRemoveIds(addedFilteredIds, 'remove-all')}
            >
              {bulkBusyKey === 'remove-all' ? (
                <Spinner size="sm" />
              ) : (
                <Trash2Icon className="size-3" />
              )}
              移除筛选结果
            </Button>
          </div>
        </div>

        {displayError && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {displayError}
          </div>
        )}
        {displayNotice && !displayError && (
          <div
            role="status"
            className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300"
          >
            {displayNotice}
          </div>
        )}

        {/* Model List */}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto rounded-lg border bg-surface-subtle/50 p-3">
          {fetchingRemote && grouped.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Spinner size="sm" />
              正在拉取服务端模型目录…
            </div>
          ) : grouped.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center text-xs text-muted-foreground">
              <span>当前筛选条件下没有匹配的模型</span>
              {(query.trim() !== '' || chip !== 'all') && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => {
                    setQuery('');
                    setChip('all');
                  }}
                >
                  重置筛选
                </Button>
              )}
            </div>
          ) : (
            grouped.map((group) => {
              const unaddedInFamily = group.models
                .filter((m) => !activeIds.has(m.id))
                .map((m) => m.id);
              const addedInFamily = group.models
                .filter((m) => activeIds.has(m.id))
                .map((m) => m.id);
              const addFamilyKey = `add-family:${group.family}`;
              const removeFamilyKey = `remove-family:${group.family}`;

              return (
                <div key={group.family} className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                        {group.family}
                      </span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {addedInFamily.length}/{group.models.length}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {unaddedInFamily.length > 0 && (
                        <button
                          type="button"
                          aria-label={`全选 ${group.family} 系列`}
                          disabled={bulkBusyKey !== null}
                          onClick={() => void executeAddIds(unaddedInFamily, addFamilyKey)}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
                        >
                          {bulkBusyKey === addFamilyKey ? (
                            <Spinner size="sm" />
                          ) : (
                            <PlusIcon className="size-2.5" />
                          )}
                          全选本系列
                        </button>
                      )}
                      {addedInFamily.length > 0 && (
                        <button
                          type="button"
                          aria-label={`移除 ${group.family} 系列`}
                          disabled={bulkBusyKey !== null}
                          onClick={() =>
                            void executeRemoveIds(addedInFamily, removeFamilyKey)
                          }
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                        >
                          {bulkBusyKey === removeFamilyKey ? (
                            <Spinner size="sm" />
                          ) : (
                            <MinusIcon className="size-2.5" />
                          )}
                          移除本系列
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="divide-y rounded-lg border bg-card">
                    {group.models.map((model) => {
                      const isAdded = activeIds.has(model.id);
                      const isBusy = busyId === model.id;
                      return (
                        <div
                          key={model.id}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-medium text-foreground">
                                {model.label}
                              </span>
                              {model.modality === 'image' && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-sky-500/30 bg-sky-500/8 px-1.5 py-0 text-[10px] text-sky-700 dark:text-sky-300"
                                >
                                  <ImageIcon className="size-2.5" />
                                  生图
                                </Badge>
                              )}
                              {model.modality === 'video' && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-violet-500/30 bg-violet-500/8 px-1.5 py-0 text-[10px] text-violet-700 dark:text-violet-300"
                                >
                                  <FilmIcon className="size-2.5" />
                                  生视频
                                </Badge>
                              )}
                              {model.modality === 'embedding' && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-border bg-muted/60 px-1.5 py-0 text-[10px] text-muted-foreground"
                                >
                                  <DatabaseIcon className="size-2.5" />
                                  向量
                                </Badge>
                              )}
                              {model.modality === 'audio' && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-teal-500/30 bg-teal-500/8 px-1.5 py-0 text-[10px] text-teal-700 dark:text-teal-300"
                                >
                                  <AudioLinesIcon className="size-2.5" />
                                  语音
                                </Badge>
                              )}
                              {model.modality === 'chat' && model.supportsThinking && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-indigo-500/30 bg-indigo-500/8 px-1.5 py-0 text-[10px] text-indigo-700 dark:text-indigo-300"
                                >
                                  <BrainIcon className="size-2.5" />
                                  推理
                                </Badge>
                              )}
                              {model.modality === 'chat' && model.supportsVision && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-emerald-500/30 bg-emerald-500/8 px-1.5 py-0 text-[10px] text-emerald-700 dark:text-emerald-300"
                                >
                                  <EyeIcon className="size-2.5" />
                                  视觉
                                </Badge>
                              )}
                              {model.modality === 'chat' && model.supportsTools && (
                                <Badge
                                  variant="outline"
                                  className="gap-0.5 border-amber-500/30 bg-amber-500/8 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
                                >
                                  <WrenchIcon className="size-2.5" />
                                  工具
                                </Badge>
                              )}
                            </div>
                            {model.label !== model.id && (
                              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                {model.id}
                              </p>
                            )}
                          </div>

                          <Button
                            type="button"
                            size="icon-sm"
                            variant="outline"
                            disabled={isBusy || bulkBusyKey !== null}
                            aria-label={isAdded ? `移除模型 ${model.id}` : `添加模型 ${model.id}`}
                            onClick={() => void handleToggle(model.id, isAdded)}
                            className={cn(
                              'size-7 shrink-0 rounded-md transition-colors',
                              isAdded
                                ? 'border-rose-500/35 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 hover:text-rose-700 dark:text-rose-400'
                                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-700 dark:text-emerald-400',
                            )}
                          >
                            {isBusy ? (
                              <Spinner size="sm" />
                            ) : isAdded ? (
                              <MinusIcon className="size-3.5" />
                            ) : (
                              <PlusIcon className="size-3.5" />
                            )}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
