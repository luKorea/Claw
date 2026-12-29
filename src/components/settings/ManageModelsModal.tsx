import { useMemo, useState } from 'react';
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
  defaultSupportsThinking = false,
  defaultSupportsTools = true,
}: ManageModelsModalProps) {
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState<ModelFilterChip>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addingAll, setAddingAll] = useState(false);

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

  const handleToggle = async (modelId: string, currentlyActive: boolean) => {
    setBusyId(modelId);
    try {
      if (currentlyActive) {
        await onRemoveModel(modelId);
      } else {
        await onAddModel(modelId);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAddAllFiltered = async () => {
    if (unaddedFilteredIds.length === 0) return;
    setAddingAll(true);
    try {
      if (onAddMany) {
        await onAddMany(unaddedFilteredIds);
      } else {
        for (const id of unaddedFilteredIds) {
          await onAddModel(id);
        }
      }
    } finally {
      setAddingAll(false);
    }
  };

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

        {/* Category Filter Chips + Add All */}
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

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground tabular-nums">
              显示 {filtered.length} / {entries.length}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={unaddedFilteredIds.length === 0 || addingAll}
              onClick={() => void handleAddAllFiltered()}
            >
              {addingAll ? <Spinner size="sm" /> : <CheckIcon className="size-3" />}
              添加全部筛选结果
            </Button>
          </div>
        </div>

        {fetchError && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {fetchError}
          </div>
        )}
        {fetchNotice && !fetchError && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300">
            {fetchNotice}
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
            <div className="py-12 text-center text-xs text-muted-foreground">
              当前筛选条件下没有匹配的模型
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.family} className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
                    {group.family}
                  </span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {group.models.length}
                  </span>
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
                          disabled={isBusy}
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
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
