import {
  ChevronDownIcon,
  CpuIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  StarIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import type { groupModelsByFamily } from '@/components/settings/providerCatalog';
import { ModelCapabilityBadges } from '@/components/settings/providers/ModelCapabilityBadges';
import type { ModelCheckState } from '@/components/settings/providers/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';

export interface ProviderModelsCardProps {
  totalCount: number;
  modelSearch: string;
  onModelSearchChange: (value: string) => void;
  fetchingModels: boolean;
  onFetchModels: () => void;
  onOpenManage: () => void;
  showInlineAdd: boolean;
  onToggleInlineAdd: () => void;
  newModelInput: string;
  onNewModelInputChange: (value: string) => void;
  inlineAddPlaceholder: string;
  onConfirmInlineAdd: () => void;
  groupedVisible: ReturnType<typeof groupModelsByFamily>;
  collapsedFamilies: Record<string, boolean>;
  onToggleFamily: (family: string) => void;
  emptyText: string;
  showClearSearchOnEmpty?: boolean;
  withRowTestId?: boolean;
  modelCheckStates?: Record<string, ModelCheckState>;
  onCheckSingleModel?: (modelId: string) => void;
  isDefaultChatModel: (modelId: string) => boolean;
  onSetDefaultChatModel: (modelId: string) => void;
  defaultImageModel: string;
  onSetDefaultImageModel: (modelId: string) => void;
  defaultVideoModel: string;
  onSetDefaultVideoModel: (modelId: string) => void;
  removeDisabled?: boolean;
  onRemoveModel: (modelId: string) => void;
}

/** 内置/自定义服务商共用的模型分组列表卡片（支持筛选、内联添加、单模型检测与设为默认）。 */
export function ProviderModelsCard({
  totalCount,
  modelSearch,
  onModelSearchChange,
  fetchingModels,
  onFetchModels,
  onOpenManage,
  showInlineAdd,
  onToggleInlineAdd,
  newModelInput,
  onNewModelInputChange,
  inlineAddPlaceholder,
  onConfirmInlineAdd,
  groupedVisible,
  collapsedFamilies,
  onToggleFamily,
  emptyText,
  showClearSearchOnEmpty = false,
  withRowTestId = false,
  modelCheckStates,
  onCheckSingleModel,
  isDefaultChatModel,
  onSetDefaultChatModel,
  defaultImageModel,
  onSetDefaultImageModel,
  defaultVideoModel,
  onSetDefaultVideoModel,
  removeDisabled = false,
  onRemoveModel,
}: ProviderModelsCardProps) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <CpuIcon className="size-4 shrink-0 text-primary" />
          <h4 className="shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums">
            模型 ({totalCount})
          </h4>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[132px] flex-1 @[480px]:w-40 @[480px]:flex-none">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={modelSearch}
              onChange={(e) => onModelSearchChange(e.target.value)}
              placeholder="筛选模型…"
              className="h-7 pl-7 text-xs"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
            disabled={fetchingModels}
            onClick={onFetchModels}
          >
            {fetchingModels ? (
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
            onClick={onOpenManage}
          >
            <SlidersHorizontalIcon className="size-3" />
            管理
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 whitespace-nowrap px-2.5 text-xs"
            onClick={onToggleInlineAdd}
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
            onChange={(e) => onNewModelInputChange(e.target.value)}
            placeholder={inlineAddPlaceholder}
            className="h-8 min-w-[160px] flex-1 bg-background font-mono text-xs"
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && newModelInput.trim()) {
                e.preventDefault();
                onConfirmInlineAdd();
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            className="h-8 shrink-0 whitespace-nowrap"
            disabled={!newModelInput.trim()}
            onClick={onConfirmInlineAdd}
          >
            确认添加
          </Button>
        </div>
      )}

      {groupedVisible.length === 0 ? (
        showClearSearchOnEmpty ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            <span>
              {modelSearch.trim()
                ? `未找到匹配「${modelSearch.trim()}」的模型`
                : emptyText}
            </span>
            {modelSearch.trim() && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => onModelSearchChange('')}
              >
                清空搜索
              </Button>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            {emptyText}
          </div>
        )
      ) : (
        <div className="space-y-2.5">
          {groupedVisible.map((group) => {
            const collapsed = Boolean(collapsedFamilies[group.family]);
            return (
              <div key={group.family} className="overflow-hidden rounded-lg border">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => onToggleFamily(group.family)}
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
                        const isDefault = isDefaultChatModel(model.id);
                        const isDefaultImage = defaultImageModel === model.id;
                        const isDefaultVideo = defaultVideoModel === model.id;
                        const isChat = model.modality === 'chat';
                        const checkState = modelCheckStates?.[model.id];
                        return (
                          <div
                            key={model.id}
                            data-testid={
                              withRowTestId ? `model-row-${model.id}` : undefined
                            }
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
                              {onCheckSingleModel && isChat && checkState?.kind === 'ok' && (
                                <span className="claw-panel-enter shrink-0 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 tabular-nums dark:text-emerald-400">
                                  ✓ {checkState.latencyMs}ms
                                </span>
                              )}
                              {onCheckSingleModel && isChat && checkState?.kind === 'error' && (
                                <span
                                  title={checkState.message}
                                  className="claw-panel-enter shrink-0 whitespace-nowrap rounded-full border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:text-rose-300"
                                >
                                  不可用
                                </span>
                              )}
                              {onCheckSingleModel && isChat && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`检测模型 ${model.id}`}
                                  title="检测此模型连通性"
                                  disabled={checkState?.kind === 'checking'}
                                  className="size-6 shrink-0 text-muted-foreground hover:bg-primary/10 hover:text-primary"
                                  onClick={() => onCheckSingleModel(model.id)}
                                >
                                  {checkState?.kind === 'checking' ? (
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
                                    onClick={() => onSetDefaultChatModel(model.id)}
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
                                    onClick={() => onSetDefaultImageModel(model.id)}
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
                                    onClick={() => onSetDefaultVideoModel(model.id)}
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
                                disabled={removeDisabled}
                                className="size-6 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-600"
                                onClick={() => onRemoveModel(model.id)}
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
  );
}
