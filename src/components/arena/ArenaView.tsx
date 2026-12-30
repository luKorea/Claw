import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDownIcon,
  BrainIcon,
  Columns2Icon,
  Columns3Icon,
  LayoutGridIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SendIcon,
  SquareIcon,
} from 'lucide-react';

import { ArenaColumn, ArenaModelPopover } from '@/components/arena/ArenaColumn';
import {
  buildArenaModelCatalog,
  computeArenaHighlights,
  DEFAULT_ARENA_THINKING_BUDGET,
  ensureArenaOptionModelId,
  getArenaGridClass,
  MAX_ARENA_COLUMNS,
  MIN_ARENA_COLUMNS,
  pickDistinctArenaOptions,
} from '@/components/arena/arena-utils';
import { Button } from '@/components/ui/button';
import { useAvailableModels } from '@/hooks/useAvailableModels';
import { cn } from '@/lib/utils';
import { useArenaStore } from '@/stores/arena';
import { useSettingsStore } from '@/stores/settings';
import { useWorkstationStore } from '@/stores/workstation';

interface QuickCompareCard {
  tag: string;
  title: string;
  prompt: string;
}

const QUICK_COMPARE_CARDS: readonly QuickCompareCard[] = [
  {
    tag: '框架性能',
    title: 'React 19 Compiler 与手写 useMemo 流式渲染边界',
    prompt:
      '对比 React 19 Compiler 与手动 useMemo 在高频流式聊天列表中的性能边界与落地建议',
  },
  {
    tag: '并发工程',
    title: '支持中断与重试的 TypeScript 严格类型并发任务池',
    prompt:
      '给一个支持中断与重试的 TypeScript 异步并发任务池（最大并发 4），写出严格类型实现',
  },
  {
    tag: '架构选型',
    title: 'SQLite FTS5 混合检索对比外置向量库的落地成本',
    prompt:
      '从吞吐量、延迟和离线部署成本对比 SQLite FTS5 + 向量混合检索与外置向量库',
  },
];

const SPLIT_LAYOUT_PRESETS = [
  { count: 2, label: '2 栏', Icon: Columns2Icon },
  { count: 3, label: '3 栏', Icon: Columns3Icon },
  { count: 4, label: '4 网格', Icon: LayoutGridIcon },
] as const;

/**
 * Claw 2.0 多模型并排对比视图（ChatHub × Cherry Studio × Linear 无边距分屏架构）
 */
export function ArenaView() {
  const prompt = useArenaStore((s) => s.prompt);
  const columns = useArenaStore((s) => s.columns);
  const running = useArenaStore((s) => s.running);
  const winnerColumnId = useArenaStore((s) => s.winnerColumnId);
  const setPrompt = useArenaStore((s) => s.setPrompt);
  const addColumn = useArenaStore((s) => s.addColumn);
  const removeColumn = useArenaStore((s) => s.removeColumn);
  const setColumnModel = useArenaStore((s) => s.setColumnModel);
  const syncIdleColumnsWithAvailable = useArenaStore(
    (s) => s.syncIdleColumnsWithAvailable,
  );
  const runAll = useArenaStore((s) => s.runAll);
  const retryColumn = useArenaStore((s) => s.retryColumn);
  const cancelColumn = useArenaStore((s) => s.cancelColumn);
  const cancelAll = useArenaStore((s) => s.cancelAll);
  const promoteWinnerToChat = useArenaStore((s) => s.promoteWinnerToChat);
  const reset = useArenaStore((s) => s.reset);

  const sendShortcut = useSettingsStore((s) => s.sendShortcut);

  const localModels = useWorkstationStore((s) => s.localModels);
  const localModelsLoading = useWorkstationStore((s) => s.localModelsLoading);
  const refreshLocalModels = useWorkstationStore((s) => s.refreshLocalModels);

  const { flat: configuredFlat } = useAvailableModels();

  const configuredChatModelIds = useMemo(
    () => configuredFlat.map((model) => model.id),
    [configuredFlat],
  );

  // 服务商与自定义模型异步水合完成后，自动把仍停留在未配置默认模型上的空闲分栏对齐到真实可用模型
  useEffect(() => {
    if (configuredChatModelIds.length > 0) {
      syncIdleColumnsWithAvailable(configuredChatModelIds);
    }
  }, [configuredChatModelIds, syncIdleColumnsWithAvailable]);

  const [thinkingEnabled, setThinkingEnabled] = useState(false);
  const [syncScroll, setSyncScroll] = useState(true);
  const [promotingId, setPromotingId] = useState<string | null>(null);

  const paneBodyRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const syncingSourceIdRef = useRef<string | null>(null);

  const selectedModelIds = useMemo(() => columns.map((c) => c.model), [columns]);
  const selectedModelSet = useMemo(() => new Set(selectedModelIds), [selectedModelIds]);

  const catalog = useMemo(
    () => buildArenaModelCatalog(configuredFlat, localModels, selectedModelIds),
    [configuredFlat, localModels, selectedModelIds],
  );

  const optionById = useMemo(
    () => new Map(catalog.map((opt) => [opt.id, opt])),
    [catalog],
  );

  const localModelCount = useMemo(
    () => catalog.filter((opt) => opt.source === 'local').length,
    [catalog],
  );

  const highlights = useMemo(() => computeArenaHighlights(columns), [columns]);
  const hasAnyOutput = useMemo(
    () => columns.some((c) => c.status !== 'idle' || c.text.length > 0),
    [columns],
  );

  const canAddMore = columns.length < MAX_ARENA_COLUMNS;
  const canRemoveAny = columns.length > MIN_ARENA_COLUMNS;
  const activeLayoutIdx = SPLIT_LAYOUT_PRESETS.findIndex(
    (preset) => preset.count === columns.length,
  );

  const setPaneBodyRef = useCallback((columnId: string, el: HTMLDivElement | null) => {
    if (el) {
      paneBodyRefs.current.set(columnId, el);
    } else {
      paneBodyRefs.current.delete(columnId);
    }
  }, []);

  const handlePaneScroll = useCallback(
    (sourceId: string) => {
      if (!syncScroll) return;
      if (syncingSourceIdRef.current && syncingSourceIdRef.current !== sourceId) {
        return;
      }
      const sourceEl = paneBodyRefs.current.get(sourceId);
      if (!sourceEl) return;

      const sourceMax = sourceEl.scrollHeight - sourceEl.clientHeight;
      const ratio = sourceMax > 0 ? sourceEl.scrollTop / sourceMax : 0;

      syncingSourceIdRef.current = sourceId;
      for (const [targetId, targetEl] of paneBodyRefs.current.entries()) {
        if (targetId === sourceId) continue;
        const targetMax = targetEl.scrollHeight - targetEl.clientHeight;
        if (targetMax > 0) {
          targetEl.scrollTop = ratio * targetMax;
        }
      }

      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          syncingSourceIdRef.current = null;
        });
      } else {
        syncingSourceIdRef.current = null;
      }
    },
    [syncScroll],
  );

  const handleSelectLayoutCount = async (targetCount: 2 | 3 | 4) => {
    if (running || targetCount === columns.length) return;
    if (targetCount < columns.length) {
      const trailing = columns.slice(targetCount);
      for (const col of trailing) {
        removeColumn(col.id);
      }
      return;
    }

    const needed = targetCount - columns.length;
    const candidates = pickDistinctArenaOptions(catalog, selectedModelIds, needed);
    for (const opt of candidates) {
      const resolvedId = await ensureArenaOptionModelId(opt);
      addColumn(resolvedId);
    }
  };

  const handleAddModel = async (optionId: string) => {
    if (!optionId || !canAddMore || running) return;
    const opt = optionById.get(optionId);
    const resolvedId = opt ? await ensureArenaOptionModelId(opt) : optionId;
    addColumn(resolvedId);
  };

  const handleChangeColumnModel = async (columnId: string, optionId: string) => {
    const opt = optionById.get(optionId);
    const resolvedId = opt ? await ensureArenaOptionModelId(opt) : optionId;
    setColumnModel(columnId, resolvedId);
  };

  const handleSubmit = async () => {
    if (!prompt.trim() || running || columns.length === 0) return;
    await runAll(prompt, {
      thinkingBudget: thinkingEnabled ? DEFAULT_ARENA_THINKING_BUDGET : null,
    });
  };

  const handlePromote = async (columnId: string) => {
    if (promotingId) return;
    setPromotingId(columnId);
    try {
      await promoteWinnerToChat(columnId);
    } finally {
      setPromotingId(null);
    }
  };

  return (
    <div
      data-testid="arena-view"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* 52px 静谧顶栏：窄屏（800-960px）自动弹性紧凑与换行，防止右侧控件溢流裁切 */}
      <header className="@container flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-border/70 bg-background px-3 py-1.5 @[900px]:h-[52px] @[900px]:flex-nowrap @[900px]:gap-3 @[900px]:px-4 @[900px]:py-0">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 @[900px]:flex-nowrap @[900px]:gap-2.5">
          <div className="flex min-w-0 shrink-0 items-center gap-1.5 @[900px]:gap-2">
            <h1 className="truncate text-sm font-semibold tracking-tight whitespace-nowrap text-foreground">
              多模型对比
            </h1>
            <span className="shrink-0 rounded-md border border-border/70 bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
              {columns.length} / {MAX_ARENA_COLUMNS} 模型
            </span>
          </div>

          {/* 分栏布局预设切换器（2 栏 / 3 栏 / 4 网格 2×2） */}
          <div
            role="group"
            aria-label="分栏布局"
            className="relative isolate inline-grid shrink-0 grid-cols-3 items-center rounded-lg border border-border/80 bg-surface-subtle p-0.5"
          >
            {activeLayoutIdx >= 0 && (
              <span
                aria-hidden="true"
                style={{
                  transform: `translate3d(${activeLayoutIdx * 100}%, 0, 0)`,
                }}
                className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-background shadow-2xs ring-1 ring-black/[0.04] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-surface-elevated dark:ring-white/10"
              />
            )}

            {SPLIT_LAYOUT_PRESETS.map(({ count, label, Icon }) => {
              const active = columns.length === count;
              return (
                <button
                  key={count}
                  type="button"
                  disabled={running}
                  aria-label={label}
                  title={label}
                  aria-pressed={active}
                  onClick={() => void handleSelectLayoutCount(count)}
                  className={cn(
                    'claw-press relative z-10 inline-flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium whitespace-nowrap transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 @[780px]:px-2',
                    active
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="hidden @[680px]:inline">{label}</span>
                </button>
              );
            })}
          </div>

          {/* + 添加模型 Popover */}
          {canAddMore && (
            <ArenaModelPopover
              catalog={catalog}
              activeModelIds={selectedModelSet}
              onSelect={(optId) => void handleAddModel(optId)}
            >
              <button
                type="button"
                disabled={running}
                aria-label="添加模型"
                title="添加模型"
                className="claw-panel-enter claw-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-dashed border-border bg-surface-subtle/60 px-2 text-xs font-medium whitespace-nowrap text-foreground transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/45 hover:bg-primary/8 data-[state=open]:border-primary/50 data-[state=open]:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-50 @[900px]:px-2.5"
              >
                <PlusIcon className="size-3.5 shrink-0 text-primary" />
                <span className="hidden @[760px]:inline">添加模型</span>
              </button>
            </ArenaModelPopover>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 @[840px]:gap-1.5">
          <button
            type="button"
            aria-label="同步滚动"
            title="同步滚动"
            aria-pressed={syncScroll}
            onClick={() => setSyncScroll((prev) => !prev)}
            className={cn(
              'claw-press inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs font-medium whitespace-nowrap transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] @[860px]:px-2.5',
              syncScroll
                ? 'border-primary/35 bg-primary/10 text-accent-foreground ring-1 ring-primary/15 dark:bg-primary/15'
                : 'border-border/80 bg-surface-subtle text-muted-foreground hover:border-border hover:text-foreground',
            )}
          >
            <ArrowUpDownIcon
              className={cn(
                'size-3 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                syncScroll && 'text-primary',
              )}
            />
            <span className="hidden @[860px]:inline">同步滚动</span>
          </button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="探测本地模型"
            title="探测本地 Ollama / LM Studio 模型"
            className="h-7 gap-1.5 px-2 text-xs whitespace-nowrap @[860px]:px-2.5"
            disabled={localModelsLoading}
            onClick={() => void refreshLocalModels()}
          >
            <RefreshCwIcon
              className={cn('size-3.5 shrink-0', localModelsLoading && 'animate-spin')}
            />
            <span className="hidden @[820px]:inline">探测本地模型</span>
            {localModelCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-emerald-700 tabular-nums dark:text-emerald-300">
                <span className="size-1.5 rounded-full bg-emerald-500" />
                <span>本地 {localModelCount}</span>
              </span>
            )}
          </Button>

          {hasAnyOutput && !running && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="清空"
              title="清空对比结果"
              className="claw-panel-enter h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground @[860px]:px-2.5"
              onClick={reset}
            >
              <RotateCcwIcon className="size-3.5" />
              <span className="hidden @[780px]:inline">清空</span>
            </Button>
          )}
        </div>
      </header>

      {/* 无边距 1px 细线分割工作区 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        {hasAnyOutput && prompt.trim().length > 0 && (
          <div
            data-testid="arena-question-banner"
            className="claw-panel-enter flex shrink-0 items-center gap-2 border-b border-border/60 bg-surface-subtle/50 px-4 py-2 text-xs"
          >
            <span className="shrink-0 rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10.5px] font-medium text-accent-foreground">
              提问
            </span>
            <p className="min-w-0 flex-1 truncate text-foreground/90" title={prompt.trim()}>
              {prompt.trim()}
            </p>
          </div>
        )}

        <div
          data-testid="arena-grid"
          className={cn(
            'grid min-h-0 flex-1 overflow-hidden',
            getArenaGridClass(columns.length),
            columns.length === 3 && 'md:grid-cols-3',
          )}
        >
          {columns.map((col, idx) => (
            <ArenaColumn
              key={col.id}
              column={col}
              index={idx}
              totalColumns={columns.length}
              catalog={catalog}
              canRemove={canRemoveAny}
              isWinner={winnerColumnId === col.id}
              isFastest={highlights.fastestId === col.id}
              isCheapest={highlights.cheapestId === col.id}
              promoting={promotingId === col.id}
              bodyRef={(el) => setPaneBodyRef(col.id, el)}
              onBodyScroll={() => handlePaneScroll(col.id)}
              onChangeModel={(colId, optId) => void handleChangeColumnModel(colId, optId)}
              onRemove={removeColumn}
              onCancel={cancelColumn}
              onRetry={(colId) => void retryColumn(colId)}
              onPromote={(colId) => void handlePromote(colId)}
            />
          ))}
        </div>
      </div>

      {/* 底部居中 max-w-3xl 胶囊输入台 */}
      <footer className="shrink-0 border-t border-border/70 bg-background px-4 pt-2.5 pb-2.5">
        {!hasAnyOutput && !prompt.trim() && (
          <div
            data-testid="arena-quick-cards"
            className="claw-panel-enter mx-auto mb-2 grid max-w-3xl grid-cols-1 gap-2 sm:grid-cols-3"
          >
            {QUICK_COMPARE_CARDS.map((card) => (
              <button
                key={card.tag}
                type="button"
                onClick={() => setPrompt(card.prompt)}
                className="claw-press group flex cursor-pointer flex-col items-start gap-0.5 rounded-xl border border-border/75 bg-surface-subtle/45 px-3 py-1.5 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/40 hover:bg-surface-subtle hover:shadow-2xs"
              >
                <span className="text-[10.5px] font-medium text-accent-foreground">
                  {card.tag}
                </span>
                <span className="line-clamp-2 text-xs leading-snug text-muted-foreground transition-colors group-hover:text-foreground">
                  {card.title}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="mx-auto w-full max-w-3xl rounded-2xl border border-border bg-card p-2.5 shadow-xs transition-shadow focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12 sm:p-3">
          <textarea
            aria-label="Arena 共享提示词"
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              const isModEnter = e.metaKey || e.ctrlKey;
              const shouldSend =
                sendShortcut === 'mod+enter'
                  ? isModEnter
                  : isModEnter || !e.shiftKey;
              if (shouldSend) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={
              sendShortcut === 'mod+enter'
                ? '输入同一条提示词，并行发送至上方所有模型对比…（⌘+Enter 发送，Enter 换行）'
                : '输入同一条提示词，并行发送至上方所有模型对比…（Enter 发送，Shift+Enter 换行）'
            }
            className="max-h-36 min-h-[42px] w-full resize-none bg-transparent px-0.5 text-sm leading-[21px] text-foreground outline-none placeholder:text-muted-foreground/75"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={thinkingEnabled}
                aria-label="开启深度思考"
                disabled={running}
                onClick={() => setThinkingEnabled((prev) => !prev)}
                className={cn(
                  'claw-press inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] disabled:cursor-not-allowed disabled:opacity-50',
                  thinkingEnabled
                    ? 'border-primary/35 bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18'
                    : 'border-border/80 bg-surface-subtle/70 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                )}
              >
                <BrainIcon
                  className={cn(
                    'size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    thinkingEnabled && 'scale-105 text-primary',
                  )}
                />
                <span>深度思考</span>
              </button>

              <span className="hidden text-[11px] text-muted-foreground tabular-nums sm:inline">
                {columns.length} 路并发 · {sendShortcut === 'mod+enter' ? '⌘+Enter 发送' : 'Enter 发送'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {running ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="h-8 gap-1.5 rounded-xl px-4 text-xs font-medium"
                  onClick={cancelAll}
                >
                  <SquareIcon className="size-3 fill-current" />
                  <span>全部停止</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={!prompt.trim() || columns.length === 0}
                  onClick={() => void handleSubmit()}
                  className="h-8 gap-1.5 rounded-xl bg-primary px-4 text-xs font-medium text-primary-foreground hover:bg-primary/90"
                >
                  <SendIcon className="size-3.5" />
                  <span>并行发送</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
