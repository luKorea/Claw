import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  RotateCcwIcon,
  SearchIcon,
  SquareIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react';

import {
  formatArenaModelLabel,
  formatTokenCount,
  getArenaPaneBorderClass,
  groupArenaCatalog,
  resolveModelGroupLabel,
  resolveModelSupportsThinking,
  resolveProviderMonogram,
  type ArenaModelOption,
} from '@/components/arena/arena-utils';
import { formatDurationMs } from '@/components/canvas/canvas-utils';
import { Markdown } from '@/components/chat/Markdown';
import { ThinkingBlock } from '@/components/chat/ThinkingBlock';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { formatUsd } from '@/lib/pricing';
import { cn } from '@/lib/utils';
import type { ArenaColumnState } from '@/types/workstation';

export interface ArenaModelPopoverProps {
  catalog: readonly ArenaModelOption[];
  selectedModelId?: string;
  activeModelIds?: ReadonlySet<string>;
  align?: 'start' | 'center' | 'end';
  searchPlaceholder?: string;
  onSelect: (optionId: string) => void;
  children: ReactNode;
}

/**
 * 可搜索、按提供商分组的 Radix Popover 模型选择器（供顶部 `+ 添加模型` 与每栏模型切换器共用）
 */
export function ArenaModelPopover({
  catalog,
  selectedModelId,
  activeModelIds,
  align = 'start',
  searchPlaceholder = '搜索云端、中转或本地模型…',
  onSelect,
  children,
}: ArenaModelPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const sections = useMemo(() => groupArenaCatalog(catalog, query), [catalog, query]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery('');
    }
  };

  const handlePick = (optionId: string) => {
    onSelect(optionId);
    setOpen(false);
    setQuery('');
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-72 p-2">
        <div className="relative mb-2">
          <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-muted-foreground">
            <SearchIcon className="size-3.5" />
          </span>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label="搜索模型"
            autoComplete="off"
            className="h-8 pl-8 text-xs"
          />
        </div>

        <div className="max-h-72 overflow-y-auto overscroll-contain pr-0.5">
          {sections.length > 0 ? (
            <div className="space-y-2">
              {sections.map((section) => (
                <div key={section.group} className="space-y-0.5">
                  <div className="px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {section.group}
                  </div>
                  {section.options.map((opt) => {
                    const isCurrent = opt.id === selectedModelId;
                    const isAlreadyInGrid =
                      !selectedModelId && Boolean(activeModelIds?.has(opt.id));
                    const monogram = resolveProviderMonogram(opt.id, opt.group);

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handlePick(opt.id)}
                        className={cn(
                          'claw-press flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors duration-150 hover:bg-accent hover:text-accent-foreground',
                          isCurrent && 'bg-accent font-medium text-accent-foreground',
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'flex size-5 shrink-0 items-center justify-center rounded border text-[10px] font-bold tracking-tight',
                            monogram.toneClass,
                          )}
                        >
                          {monogram.code}
                        </span>
                        <span className="min-w-0 flex-1 truncate" title={opt.label}>
                          {opt.label}
                        </span>
                        {opt.source === 'local' && (
                          <span className="shrink-0 rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                            本地
                          </span>
                        )}
                        {opt.supportsThinking && (
                          <span className="shrink-0 rounded bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18">
                            推理
                          </span>
                        )}
                        {(isCurrent || isAlreadyInGrid) && (
                          <CheckIcon
                            className={cn(
                              'size-3.5 shrink-0',
                              isCurrent ? 'text-primary' : 'text-muted-foreground/60',
                            )}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className="px-2 py-6 text-center text-xs text-muted-foreground">
              未找到匹配的模型
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface ArenaColumnProps {
  column: ArenaColumnState;
  index: number;
  totalColumns: number;
  catalog: readonly ArenaModelOption[];
  canRemove: boolean;
  isWinner: boolean;
  isFastest: boolean;
  isCheapest: boolean;
  promoting: boolean;
  bodyRef?: (el: HTMLDivElement | null) => void;
  onBodyScroll?: () => void;
  onChangeModel: (columnId: string, optionId: string) => void;
  onRemove: (columnId: string) => void;
  onCancel: (columnId: string) => void;
  onRetry?: (columnId: string) => void;
  onPromote: (columnId: string) => void;
}

/**
 * Multi-Model Arena 无边距分屏单栏面板（44px 单行极简头部 + 同步滚动内容区 + 按需底栏）
 */
export function ArenaColumn({
  column,
  index,
  totalColumns,
  catalog,
  canRemove,
  isWinner,
  isFastest,
  isCheapest,
  promoting,
  bodyRef,
  onBodyScroll,
  onChangeModel,
  onRemove,
  onCancel,
  onRetry,
  onPromote,
}: ArenaColumnProps) {
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(0);
  const [copied, setCopied] = useState(false);

  // 流式输出期间实时刷新耗时计数
  useEffect(() => {
    if (column.status !== 'streaming') {
      setLiveElapsedMs(0);
      return;
    }
    const started = Date.now();
    setLiveElapsedMs(0);
    const interval = setInterval(() => {
      setLiveElapsedMs(Date.now() - started);
    }, 100);
    return () => clearInterval(interval);
  }, [column.status]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const modelLabel = formatArenaModelLabel(column.model);
  const groupLabel = resolveModelGroupLabel(column.model);
  const monogram = resolveProviderMonogram(column.model, groupLabel);
  const supportsThinking = resolveModelSupportsThinking(column.model, catalog);

  const totalTokens = column.usage
    ? column.usage.input_tokens + column.usage.output_tokens
    : null;
  const displayedLatencyMs =
    column.status === 'streaming' ? liveElapsedMs : column.durationMs;
  const canPromote =
    column.status !== 'streaming' &&
    column.status !== 'idle' &&
    column.text.trim().length > 0;

  const handleCopy = async () => {
    if (!column.text) return;
    try {
      await navigator.clipboard.writeText(column.text);
      setCopied(true);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  const footerSummary = useMemo(() => {
    const parts: string[] = [];
    if (totalTokens !== null) {
      parts.push(`${formatTokenCount(totalTokens)} tok`);
    }
    if (column.estimatedCostUsd !== null) {
      parts.push(column.estimatedCostUsd > 0 ? formatUsd(column.estimatedCostUsd) : 'Free');
    }
    return parts.length > 0 ? parts.join(' · ') : groupLabel;
  }, [column.estimatedCostUsd, groupLabel, totalTokens]);

  const isIdleEmpty =
    column.status === 'idle' && !column.text && !column.thinking;

  return (
    <section
      data-testid={`arena-column-${index}`}
      data-model={column.model}
      aria-label={`模型对比列 ${modelLabel}`}
      className={cn(
        '@container claw-panel-enter flex min-h-0 min-w-0 flex-col overflow-hidden bg-background transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
        getArenaPaneBorderClass(index, totalColumns),
        totalColumns === 3 && index < 2 && 'md:border-r md:border-b-0',
        isWinner && 'bg-primary/[0.035] ring-1 ring-inset ring-primary/40',
      )}
    >
      {/* 44px 单行极简分屏栏头 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-surface-subtle/35 px-2.5 @[310px]:gap-2 @[310px]:px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 @[310px]:gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold tracking-tight transition-colors duration-200',
              monogram.toneClass,
            )}
          >
            {monogram.code}
          </span>

          <ArenaModelPopover
            catalog={catalog}
            selectedModelId={column.model}
            onSelect={(optionId) => onChangeModel(column.id, optionId)}
          >
            <button
              type="button"
              aria-label={`选择第 ${index + 1} 列模型`}
              disabled={column.status === 'streaming'}
              className="claw-press group inline-flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-left text-xs font-semibold text-foreground transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-muted/70 data-[state=open]:bg-muted/80 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <span className="truncate">{modelLabel}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
            </button>
          </ArenaModelPopover>
        </div>

        {/* 右侧：按运行状态自适应展示静默标签 / 实时计时 / 遥测指标 */}
        <div className="flex shrink-0 items-center gap-1 @[310px]:gap-1.5">
          {column.status === 'idle' && (
            <>
              <span className="hidden text-[11px] whitespace-nowrap text-muted-foreground @[310px]:inline">
                {groupLabel}
              </span>
              {canRemove && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => onRemove(column.id)}
                  title="移除此对比列"
                  aria-label={`移除 ${modelLabel}`}
                >
                  <XIcon className="size-3.5" />
                </Button>
              )}
            </>
          )}

          {column.status === 'streaming' && (
            <>
              <span
                aria-hidden="true"
                className="size-2 animate-pulse rounded-full bg-primary"
              />
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {formatDurationMs(displayedLatencyMs)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-6 text-destructive hover:bg-destructive/10"
                onClick={() => onCancel(column.id)}
                title="停止该模型"
                aria-label={`停止 ${modelLabel}`}
              >
                <SquareIcon className="size-3 fill-current" />
              </Button>
            </>
          )}

          {(column.status === 'done' ||
            column.status === 'error' ||
            column.status === 'aborted') && (
            <div className="claw-panel-enter flex items-center gap-1 @[340px]:gap-1.5">
              {isFastest && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-emerald-700 transition-colors dark:text-emerald-300">
                  <ZapIcon className="size-2.5" />
                  最快
                </span>
              )}
              {isCheapest && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-sky-700 transition-colors dark:text-sky-300">
                  更省
                </span>
              )}
              {displayedLatencyMs !== null && (
                <span
                  className="shrink-0 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums"
                  title="响应耗时"
                >
                  {formatDurationMs(displayedLatencyMs)}
                </span>
              )}
              {totalTokens !== null && (
                <span
                  className="hidden shrink-0 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums @[330px]:inline"
                  title={`输入 ${column.usage?.input_tokens ?? 0} · 输出 ${column.usage?.output_tokens ?? 0}`}
                >
                  {formatTokenCount(totalTokens)} tok
                </span>
              )}
              {column.estimatedCostUsd !== null && (
                <span
                  className="hidden shrink-0 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums @[360px]:inline"
                  title="预估费用"
                >
                  {column.estimatedCostUsd > 0
                    ? formatUsd(column.estimatedCostUsd)
                    : 'Free'}
                </span>
              )}
              {column.text.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => void handleCopy()}
                  title={copied ? '已复制' : '复制回答'}
                  aria-label="复制回答"
                >
                  {copied ? (
                    <CheckIcon className="size-3.5 text-emerald-500" />
                  ) : (
                    <CopyIcon className="size-3.5" />
                  )}
                </Button>
              )}
              {canRemove && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => onRemove(column.id)}
                  title="移除此对比列"
                  aria-label={`移除 ${modelLabel}`}
                >
                  <XIcon className="size-3.5" />
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 可同步滚动的分屏输出主体 */}
      <div
        ref={bodyRef}
        onScroll={onBodyScroll}
        data-testid={`arena-pane-body-${index}`}
        className={cn(
          'min-h-0 flex-1',
          isIdleEmpty ? 'overflow-hidden p-3' : 'overflow-y-auto px-4 py-3.5',
        )}
      >
        {isIdleEmpty && (
          <div
            key={column.model}
            className="claw-panel-enter flex h-full max-h-full min-h-0 flex-col items-center justify-center gap-1.5 overflow-hidden text-center"
          >
            <div
              aria-hidden="true"
              className={cn(
                'flex shrink-0 items-center justify-center rounded-xl border text-xs font-bold tracking-tight shadow-2xs transition-colors duration-200',
                totalColumns >= 3 ? 'size-8' : 'size-8 sm:size-9',
                monogram.toneClass,
              )}
            >
              {monogram.code}
            </div>
            <p className="max-w-full truncate px-2 text-xs font-semibold text-foreground">
              {modelLabel}
            </p>
            <span className="inline-flex max-w-full shrink-0 items-center truncate rounded-full border border-border/70 bg-surface-subtle/70 px-2 py-0.5 text-[10.5px] leading-tight text-muted-foreground">
              {totalColumns >= 3
                ? groupLabel
                : `${groupLabel} · ${supportsThinking ? '支持深度思考' : '高速流式响应'}`}
            </span>
          </div>
        )}

        {column.thinking && (
          <ThinkingBlock
            text={column.thinking}
            streaming={column.status === 'streaming'}
            hasAnswer={Boolean(column.text)}
            compact
          />
        )}

        {column.text && <Markdown>{column.text}</Markdown>}

        {column.status === 'streaming' && !column.text && !column.thinking && (
          <div className="claw-panel-enter flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>正在建立流式响应…</span>
          </div>
        )}

        {column.status === 'error' && (
          <div className="claw-panel-enter mt-2 flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
            <div className="flex items-start gap-2">
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {column.error || '请求执行失败'}
              </span>
            </div>
            {onRetry && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`单列重试 ${modelLabel}`}
                  className="claw-press h-7 gap-1 border-destructive/30 bg-background/85 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => onRetry(column.id)}
                >
                  <RotateCcwIcon className="size-3" />
                  <span>单列重试</span>
                </Button>
              </div>
            )}
          </div>
        )}

        {column.status === 'aborted' && (
          <div className="claw-panel-enter mt-2 inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
            已停止生成
          </div>
        )}
      </div>

      {/* 静谧动作底栏：仅在具备有效回复可转入主对话时渲染 */}
      {canPromote && (
        <div className="claw-panel-enter flex shrink-0 items-center justify-between gap-2 border-t border-border/50 bg-surface-subtle/25 px-2.5 py-1.5 transition-colors duration-200 @[320px]:px-3.5">
          {isWinner ? (
            <span className="claw-panel-enter inline-flex min-w-0 flex-1 items-center gap-1 truncate text-[11px] font-medium text-accent-foreground">
              <CheckIcon className="size-3.5 shrink-0 text-primary" />
              <span className="truncate">已采纳至主对话</span>
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground tabular-nums">
              {footerSummary}
            </span>
          )}

          <Button
            type="button"
            size="sm"
            variant={isWinner ? 'outline' : 'ghost'}
            disabled={promoting}
            aria-label="选定此回复，转入主对话"
            title="选定此回复，转入主对话"
            onClick={() => onPromote(column.id)}
            className={cn(
              'claw-press h-7 shrink-0 gap-1 rounded-lg px-2 text-xs font-medium whitespace-nowrap transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] @[320px]:px-2.5',
              isWinner
                ? 'border-primary/35 bg-primary/10 text-accent-foreground hover:bg-primary/15'
                : 'text-foreground hover:bg-primary/10 hover:text-accent-foreground',
            )}
          >
            {promoting ? (
              <Spinner size="sm" />
            ) : (
              <ArrowUpRightIcon className="size-3.5 shrink-0" />
            )}
            {totalColumns >= 3 ? (
              <>
                <span className="hidden @[400px]:inline">选定此回复，转入主对话</span>
                <span className="@[400px]:hidden">
                  {isWinner ? '已采纳' : '采纳转入'}
                </span>
              </>
            ) : (
              <>
                <span className="hidden @[340px]:inline">选定此回复，转入主对话</span>
                <span className="@[340px]:hidden">
                  {isWinner ? '已采纳' : '采纳转入'}
                </span>
              </>
            )}
          </Button>
        </div>
      )}
    </section>
  );
}
