import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BrainIcon,
  CheckIcon,
  FolderOpenIcon,
  GlobeIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { useMemoriesStore } from '@/stores/memories';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { MemoryCategory, MemoryEntry, MemoryScope } from '@/types/workstation';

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
import { Textarea } from '@/components/ui/textarea';

const CATEGORY_META: Record<
  MemoryCategory,
  { label: string; badgeClass: string }
> = {
  preference: {
    label: '偏好',
    badgeClass: 'border-primary/25 bg-primary/10 text-primary',
  },
  fact: {
    label: '事实',
    badgeClass: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
  },
  decision: {
    label: '架构决策',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  workflow: {
    label: '工作流',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
};

const ALL_CATEGORIES: readonly MemoryCategory[] = [
  'preference',
  'fact',
  'decision',
  'workflow',
];

function formatTimestamp(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Claw 2.0 长期记忆管理中心。
 */
export function MemoryView() {
  const memories = useMemoriesStore((s) => s.memories);
  const hydrated = useMemoriesStore((s) => s.hydrated);
  const loading = useMemoriesStore((s) => s.loading);
  const storeError = useMemoriesStore((s) => s.error);
  const hydrate = useMemoriesStore((s) => s.hydrate);
  const saveMemory = useMemoriesStore((s) => s.saveMemory);
  const updateMemory = useMemoriesStore((s) => s.updateMemory);
  const toggleMemory = useMemoriesStore((s) => s.toggleMemory);
  const togglePinMemory = useMemoriesStore((s) => s.togglePin);
  const deleteMemory = useMemoriesStore((s) => s.deleteMemory);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );
  const workspaceNameMap = useMemo(
    () => new Map(workspaces.map((w) => [w.id, w.name])),
    [workspaces],
  );

  const [scopeFilter, setScopeFilter] = useState<'all' | MemoryScope>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | MemoryCategory>('all');
  const [query, setQuery] = useState('');
  const [pinningId, setPinningId] = useState<string | null>(null);

  // Inline create form state
  const [newScope, setNewScope] = useState<MemoryScope>('global');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('preference');
  const [newContent, setNewContent] = useState('');
  const [creating, setCreating] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('fact');
  const [editScope, setEditScope] = useState<MemoryScope>('global');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingEntry, setDeletingEntry] = useState<MemoryEntry | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const scopeGroupRef = useRef<HTMLDivElement | null>(null);
  const scopeButtonRefs = useRef<Record<'all' | MemoryScope, HTMLButtonElement | null>>({
    all: null,
    global: null,
    workspace: null,
  });
  const [scopePillRect, setScopePillRect] = useState<{ left: number; width: number }>({
    left: 0,
    width: 0,
  });

  const scopeOptions = useMemo(
    () =>
      [
        { id: 'all', label: '全部' },
        { id: 'global', label: '全局记忆' },
        {
          id: 'workspace',
          label: activeWorkspace ? `当前工作区 (${activeWorkspace.name})` : '当前工作区',
        },
      ] as const,
    [activeWorkspace],
  );

  const measureScopePill = useCallback(() => {
    const btn = scopeButtonRefs.current[scopeFilter];
    if (!btn) return;
    setScopePillRect({ left: btn.offsetLeft, width: btn.offsetWidth });
  }, [scopeFilter]);

  useLayoutEffect(() => {
    measureScopePill();
    if (typeof ResizeObserver === 'undefined' || !scopeGroupRef.current) return undefined;
    const observer = new ResizeObserver(() => measureScopePill());
    observer.observe(scopeGroupRef.current);
    return () => observer.disconnect();
  }, [measureScopePill, scopeOptions]);

  useEffect(() => {
    if (!hydrated) void hydrate();
  }, [hydrate, hydrated]);

  // 无激活工作区时自动回退作用域，防止卡在无效的 workspace 作用域
  useEffect(() => {
    if (!activeWorkspaceId) {
      if (newScope === 'workspace') setNewScope('global');
      if (scopeFilter === 'workspace') setScopeFilter('all');
    }
  }, [activeWorkspaceId, newScope, scopeFilter]);

  const hasActiveFilters =
    Boolean(query.trim()) || scopeFilter !== 'all' || categoryFilter !== 'all';

  const resetFilters = () => {
    setQuery('');
    setScopeFilter('all');
    setCategoryFilter('all');
  };

  const handleTogglePin = async (entry: MemoryEntry) => {
    if (pinningId === entry.id) return;
    setActionError(null);
    setPinningId(entry.id);
    try {
      await togglePinMemory(entry.id, !entry.pinned);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinningId((cur) => (cur === entry.id ? null : cur));
    }
  };

  const filteredMemories = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = memories.filter((m) => {
      if (scopeFilter === 'global' && m.scope !== 'global') return false;
      if (scopeFilter === 'workspace') {
        if (m.scope !== 'workspace') return false;
        if (activeWorkspaceId && m.workspaceId && m.workspaceId !== activeWorkspaceId) {
          return false;
        }
      }
      if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
      if (!q) return true;
      return m.content.toLowerCase().includes(q);
    });
    return [...matched].sort((a, b) => {
      const aPinned = a.pinned ? 1 : 0;
      const bPinned = b.pinned ? 1 : 0;
      return bPinned - aPinned;
    });
  }, [activeWorkspaceId, categoryFilter, memories, query, scopeFilter]);

  const enabledCount = useMemo(
    () => memories.filter((m) => m.enabled).length,
    [memories],
  );

  const handleCreate = async () => {
    const trimmed = newContent.trim();
    if (!trimmed) {
      setActionError('请输入记忆内容');
      return;
    }
    if (newScope === 'workspace' && !activeWorkspaceId) {
      setActionError('当前未绑定激活工作区，请先选择全局记忆或绑定工作区');
      return;
    }

    setCreating(true);
    setActionError(null);
    try {
      await saveMemory({
        scope: newScope,
        workspaceId: newScope === 'workspace' ? activeWorkspaceId : null,
        category: newCategory,
        content: trimmed,
        enabled: true,
      });
      setNewContent('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const beginEdit = (entry: MemoryEntry) => {
    setEditingId(entry.id);
    setEditContent(entry.content);
    setEditCategory(entry.category);
    setEditScope(entry.scope);
    setActionError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditContent('');
  };

  const handleSaveEdit = async (entry: MemoryEntry) => {
    const trimmed = editContent.trim();
    if (!trimmed) {
      setActionError('记忆内容不能为空');
      return;
    }
    const targetWorkspaceId = entry.workspaceId ?? activeWorkspaceId;
    if (editScope === 'workspace' && !targetWorkspaceId) {
      setActionError('当前未绑定激活工作区，无法切换为工作区记忆，请先在工作台绑定工作区');
      return;
    }
    setSavingEdit(true);
    setActionError(null);
    try {
      await updateMemory({
        id: entry.id,
        content: trimmed,
        category: editCategory,
        scope: editScope,
        workspaceId: editScope === 'workspace' ? targetWorkspaceId : null,
      });
      setEditingId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="claw-view-enter flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <BrainIcon className="size-4 shrink-0 text-primary" />
          <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
            长期记忆中心
          </h1>
          <Badge variant="secondary" className="shrink-0 px-1.5 py-0.5 text-[11px] tabular-nums">
            已启用 {enabledCount} / {memories.length}
          </Badge>
          <p className="hidden lg:inline min-w-0 truncate text-xs text-muted-foreground">
            管理跨会话自动注入的用户偏好、项目事实、架构决策与工作流规范
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="claw-press h-8 shrink-0 text-xs"
          onClick={() => void hydrate(undefined, { force: true })}
          disabled={loading}
        >
          {loading ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
          刷新
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="mx-auto w-full max-w-6xl space-y-4">
          {/* 内联新增记忆表单 */}
          <div className="rounded-xl border bg-card p-4 transition-colors duration-200 focus-within:border-primary/40">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">新增记忆</h2>
              <span className="text-xs text-muted-foreground">
                保存后将立即对后续对话生效，随时可开关或编辑
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-[170px_140px_minmax(0,1fr)_auto]">
              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">作用域</Label>
                <Select
                  value={newScope}
                  onValueChange={(v) => {
                    if (v === 'workspace' && !activeWorkspaceId) {
                      setActionError('当前未绑定激活工作区，无法选择工作区作用域，请先在工作台绑定工作区');
                      return;
                    }
                    setActionError(null);
                    setNewScope(v as MemoryScope);
                  }}
                >
                  <SelectTrigger className="h-9 gap-2 overflow-hidden pr-2 text-xs [&>span]:min-w-0 [&>span]:truncate">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="global">全局记忆</SelectItem>
                    <SelectItem value="workspace" disabled={!activeWorkspaceId}>
                      {activeWorkspace ? `工作区 · ${activeWorkspace.name}` : '当前工作区（未绑定）'}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-[11px] text-muted-foreground">分类</Label>
                <Select
                  value={newCategory}
                  onValueChange={(v) => setNewCategory(v as MemoryCategory)}
                >
                  <SelectTrigger className="h-9 gap-2 overflow-hidden pr-2 text-xs [&>span]:min-w-0 [&>span]:truncate">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ALL_CATEGORIES.map((cat) => (
                      <SelectItem key={cat} value={cat}>
                        {CATEGORY_META[cat].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <Label htmlFor="memory-new-content" className="text-[11px] text-muted-foreground">
                  记忆内容
                </Label>
                <Input
                  id="memory-new-content"
                  value={newContent}
                  placeholder="例如：默认使用 TypeScript 严格模式，不省略返回类型..."
                  className="h-9 text-xs"
                  onChange={(e) => {
                    setNewContent(e.target.value);
                    setActionError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      void handleCreate();
                    }
                  }}
                />
              </div>

              <div className="flex items-end">
                <Button
                  type="button"
                  size="sm"
                  className="claw-press h-9 w-full sm:w-auto"
                  disabled={creating || !newContent.trim()}
                  onClick={() => void handleCreate()}
                >
                  {creating ? <Spinner size="sm" /> : <PlusIcon className="size-4" />}
                  新增记忆
                </Button>
              </div>
            </div>

            {!activeWorkspaceId && (
              <p className="mt-2 text-[11px] text-muted-foreground">
                提示：当前未绑定工作区，工作区作用域不可用；请在侧栏选择或绑定工作区后管理项目级记忆。
              </p>
            )}

            {(actionError || storeError) && (
              <p role="alert" className="claw-panel-enter mt-2 text-xs text-destructive">
                {actionError ?? storeError}
              </p>
            )}
          </div>

          {/* 过滤工具栏 */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div
                ref={scopeGroupRef}
                role="group"
                aria-label="记忆作用域筛选"
                className="relative flex items-center gap-1 rounded-lg border bg-muted/30 p-0.5"
              >
                {scopePillRect.width > 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0.5 left-0 rounded-md bg-background shadow-xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                    style={{
                      transform: `translateX(${scopePillRect.left}px)`,
                      width: `${scopePillRect.width}px`,
                    }}
                  />
                )}
                {scopeOptions.map((item) => {
                  const isActive = scopeFilter === item.id;
                  const disabledWorkspaceFilter =
                    item.id === 'workspace' && !activeWorkspaceId;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        scopeButtonRefs.current[item.id] = el;
                      }}
                      type="button"
                      aria-disabled={disabledWorkspaceFilter || undefined}
                      title={
                        disabledWorkspaceFilter
                          ? '请先在工作台绑定工作区后再筛选工作区记忆'
                          : undefined
                      }
                      onClick={() => {
                        if (disabledWorkspaceFilter) {
                          setActionError('当前未绑定激活工作区，无法切换到工作区作用域，请先在工作台绑定工作区');
                          return;
                        }
                        setActionError(null);
                        setScopeFilter(item.id);
                      }}
                      className={cn(
                        'claw-press relative z-10 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors duration-200',
                        disabledWorkspaceFilter
                          ? 'cursor-not-allowed text-muted-foreground/50'
                          : isActive
                            ? cn('text-foreground', scopePillRect.width === 0 && 'bg-background shadow-xs')
                            : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div role="group" aria-label="记忆分类筛选" className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCategoryFilter('all')}
                  className={cn(
                    'claw-press rounded-md border px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    categoryFilter === 'all'
                      ? 'border-primary/45 bg-primary/12 text-primary shadow-2xs'
                      : 'border-border bg-background text-muted-foreground hover:border-primary/25 hover:bg-muted/40 hover:text-foreground',
                  )}
                >
                  全部分类
                </button>
                {ALL_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={cn(
                      'claw-press rounded-md border px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      categoryFilter === cat
                        ? cn(CATEGORY_META[cat].badgeClass, 'shadow-2xs')
                        : 'border-border bg-background text-muted-foreground hover:border-primary/25 hover:bg-muted/40 hover:text-foreground',
                    )}
                  >
                    {CATEGORY_META[cat].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative w-full sm:w-64">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索记忆关键词..."
                className="h-8 pr-7 pl-8 text-xs"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清除搜索关键词"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
          </div>

          {/* 记忆条目列表 */}
          <div className="overflow-hidden rounded-xl border bg-card">
            {loading && memories.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Spinner size="sm" />
                正在加载长期记忆...
              </div>
            ) : filteredMemories.length === 0 ? (
              <div
                key={`empty-${scopeFilter}-${categoryFilter}-${Boolean(query.trim())}`}
                className="claw-panel-enter flex flex-col items-center justify-center px-6 py-14 text-center"
              >
                <div className="flex size-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/8 text-primary">
                  <BrainIcon className="size-5" />
                </div>
                <p className="mt-3 text-sm font-medium text-foreground">
                  {hasActiveFilters ? '没有匹配的长期记忆条目' : '暂无长期记忆条目'}
                </p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                  {hasActiveFilters
                    ? '当前关键词或分类筛选未命中任何记忆，可一键清空筛选条件查看全部记录。'
                    : '在上方表单录入用户偏好、架构决策或工作流规范，后续对话将自动注入上下文。'}
                </p>
                {hasActiveFilters && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="claw-press mt-4 h-8 text-xs"
                    onClick={resetFilters}
                  >
                    <XIcon className="size-3.5" />
                    清空筛选条件
                  </Button>
                )}
              </div>
            ) : (
              <div
                key={`${scopeFilter}-${categoryFilter}`}
                className="claw-panel-enter divide-y"
              >
                {filteredMemories.map((entry) => {
                  const isEditing = editingId === entry.id;
                  const isPinned = Boolean(entry.pinned);
                  const canUseWorkspaceScope = Boolean(
                    activeWorkspaceId || entry.workspaceId,
                  );
                  const meta = CATEGORY_META[entry.category];
                  const wsName = entry.workspaceId
                    ? workspaceNameMap.get(entry.workspaceId) ?? entry.workspaceId
                    : null;

                  return (
                    <div
                      key={entry.id}
                      className={cn(
                        'group relative px-4 py-3.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-muted/25',
                        isPinned && 'bg-primary/[0.03]',
                        !entry.enabled && 'bg-muted/20 opacity-65',
                      )}
                    >
                      {isPinned && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-2.5 left-0 w-0.5 rounded-r bg-primary"
                        />
                      )}
                      {isEditing ? (
                        <div className="claw-panel-enter space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <Select
                              value={editScope}
                              onValueChange={(v) => {
                                if (v === 'workspace' && !canUseWorkspaceScope) {
                                  setActionError('当前未绑定激活工作区，无法切换为工作区记忆，请先在工作台绑定工作区');
                                  return;
                                }
                                setActionError(null);
                                setEditScope(v as MemoryScope);
                              }}
                            >
                              <SelectTrigger
                                aria-label="编辑记忆作用域"
                                className="h-8 w-44 text-xs"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="global">全局记忆</SelectItem>
                                <SelectItem
                                  value="workspace"
                                  disabled={!canUseWorkspaceScope}
                                >
                                  {canUseWorkspaceScope
                                    ? '工作区记忆'
                                    : '工作区记忆（未绑定工作区）'}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                            <Select
                              value={editCategory}
                              onValueChange={(v) => setEditCategory(v as MemoryCategory)}
                            >
                              <SelectTrigger className="h-8 w-32 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {ALL_CATEGORIES.map((cat) => (
                                  <SelectItem key={cat} value={cat}>
                                    {CATEGORY_META[cat].label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {!canUseWorkspaceScope && (
                              <span className="text-[11px] text-muted-foreground">
                                无激活工作区，仅支持全局作用域
                              </span>
                            )}
                          </div>
                          <Textarea
                            aria-label="编辑记忆内容"
                            value={editContent}
                            onChange={(e) => setEditContent(e.target.value)}
                            className="min-h-20 text-xs"
                          />
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="claw-press"
                              onClick={cancelEdit}
                            >
                              <XIcon className="size-3.5" />
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="claw-press"
                              disabled={savingEdit}
                              onClick={() => void handleSaveEdit(entry)}
                            >
                              {savingEdit ? <Spinner size="sm" /> : <CheckIcon className="size-3.5" />}
                              保存
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors duration-200',
                                  meta.badgeClass,
                                )}
                              >
                                {meta.label}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {entry.scope === 'global' ? (
                                  <>
                                    <GlobeIcon className="size-2.5" />
                                    全局
                                  </>
                                ) : (
                                  <>
                                    <FolderOpenIcon className="size-2.5" />
                                    {wsName ?? '工作区'}
                                  </>
                                )}
                              </span>
                              {isPinned && (
                                <span className="inline-flex items-center gap-1 rounded border border-primary/25 bg-primary/8 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                  <PinIcon className="size-2.5" />
                                  优先置顶
                                </span>
                              )}
                              <span className="text-[11px] text-muted-foreground tabular-nums">
                                {formatTimestamp(entry.updatedAt)}
                              </span>
                            </div>
                            <p className="text-sm leading-relaxed text-foreground">
                              {entry.content}
                            </p>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            <Switch
                              aria-label={`启用记忆 ${entry.id}`}
                              checked={entry.enabled}
                              onCheckedChange={() => void toggleMemory(entry.id)}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={pinningId === entry.id}
                              className={cn(
                                'claw-press transition-opacity',
                                isPinned
                                  ? 'text-primary opacity-100'
                                  : 'text-muted-foreground opacity-70 hover:text-foreground group-hover:opacity-100',
                              )}
                              aria-pressed={isPinned}
                              aria-label={`${isPinned ? '取消置顶' : '置顶'}记忆 ${entry.id}`}
                              onClick={() => void handleTogglePin(entry)}
                            >
                              <PinIcon className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="claw-press"
                              aria-label={`编辑记忆 ${entry.id}`}
                              onClick={() => beginEdit(entry)}
                            >
                              <PencilIcon className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="claw-press"
                              aria-label={`删除记忆 ${entry.id}`}
                              onClick={() => setDeletingEntry(entry)}
                            >
                              <Trash2Icon className="size-3.5 text-muted-foreground transition-colors hover:text-destructive" />
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deletingEntry)}
        onOpenChange={(open) => {
          if (!open) setDeletingEntry(null);
        }}
        title="删除长期记忆"
        description="删除后该条记忆将不再注入后续对话上下文。"
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (deletingEntry) {
            await deleteMemory(deletingEntry.id);
            setDeletingEntry(null);
          }
        }}
      />
    </div>
  );
}
