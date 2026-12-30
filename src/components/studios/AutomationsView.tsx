import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  ArrowUpRightIcon,
  BotIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  ClockIcon,
  FolderOpenIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';

import { useAvailableModels } from '@/hooks/useAvailableModels';
import { executeAutomationTask } from '@/lib/automation-runner';
import { conversationApi, messageApi } from '@/lib/db';
import { cn } from '@/lib/utils';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { Message } from '@/types/conversation';
import { ALL_MODELS } from '@/types/providers';
import type {
  Attachment,
  AutomationInput,
  AutomationRun,
  AutomationRunStatus,
  AutomationTask,
} from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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

const NONE_SENTINEL = '__none__';

interface CronPreset {
  id: string;
  label: string;
  expr: string;
}

const CRON_PRESETS: readonly CronPreset[] = [
  { id: 'daily-9', label: '每天 09:00', expr: '0 9 * * *' },
  { id: 'hourly', label: '每小时', expr: '0 * * * *' },
  { id: 'weekday-18', label: '工作日 18:00', expr: '0 18 * * 1-5' },
  { id: 'monday-9', label: '每周一 09:00', expr: '0 9 * * 1' },
];

function describeCronExpr(expr: string): string {
  const normalized = expr.trim().replace(/\s+/g, ' ');
  const exact: Record<string, string> = {
    '0 9 * * *': '每天 09:00',
    '0 * * * *': '每小时整点',
    '0 18 * * 1-5': '工作日 18:00',
    '0 9 * * 1-5': '工作日 09:00',
    '0 9 * * 1': '每周一 09:00',
    '0 10 * * 1': '每周一 10:00',
  };
  if (exact[normalized]) return exact[normalized];

  const parts = normalized.split(' ');
  if (parts.length !== 5) return '自定义 Cron';
  const [min, hour, dom, mon, dow] = parts;
  if (dom === '*' && mon === '*') {
    if (hour === '*' && min?.startsWith('*/')) {
      return `每 ${min.slice(2)} 分钟`;
    }
    if (hour && /^\d+$/.test(hour) && min && /^\d+$/.test(min)) {
      const hh = hour.padStart(2, '0');
      const mm = min.padStart(2, '0');
      if (dow === '*') return `每天 ${hh}:${mm}`;
      if (dow === '1-5') return `工作日 ${hh}:${mm}`;
      if (dow === '1') return `每周一 ${hh}:${mm}`;
    }
  }
  return '自定义周期';
}

function formatDateTime(ts: number | null | undefined): string {
  if (!ts) return '尚未运行';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(startedAt: number, finishedAt?: number | null): string {
  if (!finishedAt || finishedAt < startedAt) return '进行中';
  const ms = finishedAt - startedAt;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function safeParseJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function restoreMessage(m: Message): ChatMessage {
  const parsed = safeParseJson<unknown>(m.content);
  let blocks: ContentBlock[] = Array.isArray(parsed)
    ? (parsed as ContentBlock[])
    : typeof m.content === 'string' && m.content.trim().length > 0
      ? [{ type: 'text', text: m.content }]
      : [];

  if (m.thinking && !blocks.some((b) => b.type === 'thinking')) {
    blocks = [{ type: 'thinking', thinking: m.thinking }, ...blocks];
  }

  const parsedToolCalls = safeParseJson<ContentBlock[]>(m.tool_calls);
  if (
    Array.isArray(parsedToolCalls) &&
    parsedToolCalls.length > 0 &&
    !blocks.some((b) => b.type === 'tool_use')
  ) {
    blocks = [...blocks, ...parsedToolCalls];
  }

  const parsedToolResults = safeParseJson<ContentBlock[]>(m.tool_results);
  if (
    Array.isArray(parsedToolResults) &&
    parsedToolResults.length > 0 &&
    !blocks.some((b) => b.type === 'tool_result')
  ) {
    blocks = [...blocks, ...parsedToolResults];
  }

  return {
    id: m.id,
    parentId: m.parent_id,
    role: m.role as ChatMessage['role'],
    content: blocks,
    model: m.model ?? undefined,
    attachments: safeParseJson<Attachment[]>(m.attachments),
    usage: safeParseJson<Usage>(m.usage),
    createdAt: m.created_at,
  };
}

function StatusBadge({ status }: { status?: AutomationRunStatus | null }) {
  if (status === 'success') {
    return (
      <span
        key="success"
        className="claw-panel-enter inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 transition-colors duration-200 dark:text-emerald-300"
      >
        <CheckCircle2Icon className="size-3" />
        成功
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span
        key="running"
        className="claw-panel-enter inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary transition-colors duration-200"
      >
        <Spinner size="sm" />
        运行中
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span
        key="failed"
        className="claw-panel-enter inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive transition-colors duration-200"
      >
        <AlertCircleIcon className="size-3" />
        失败
      </span>
    );
  }
  return (
    <span
      key="idle"
      className="inline-flex items-center gap-1 rounded border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors duration-200"
    >
      未运行
    </span>
  );
}

function emptyAutomationForm(): AutomationInput {
  return {
    name: '',
    cronExpr: '0 9 * * *',
    prompt: '',
    workspaceId: null,
    agentProfileId: null,
    model: null,
    enabled: true,
  };
}

function formFromTask(task: AutomationTask): AutomationInput {
  return {
    id: task.id,
    name: task.name,
    cronExpr: task.cronExpr,
    prompt: task.prompt,
    workspaceId: task.workspaceId ?? null,
    agentProfileId: task.agentProfileId ?? null,
    model: task.model ?? null,
    enabled: task.enabled,
  };
}

interface AutomationEditorDialogProps {
  open: boolean;
  initial: AutomationInput;
  isEditing: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: AutomationInput) => Promise<void>;
}

function AutomationEditorDialog({
  open,
  initial,
  isEditing,
  onOpenChange,
  onSave,
}: AutomationEditorDialogProps) {
  const [form, setForm] = useState<AutomationInput>(initial);
  const [customMode, setCustomMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cronInputRef = useRef<HTMLInputElement | null>(null);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const agents = useAgentsStore((s) => s.profiles);
  const { flat: availableModels } = useAvailableModels();

  useEffect(() => {
    if (open) {
      setForm(initial);
      const isPreset = CRON_PRESETS.some((p) => p.expr === initial.cronExpr.trim());
      setCustomMode(!isPreset);
      setError(null);
    }
  }, [initial, open]);

  const modelOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of ALL_MODELS) map.set(m.id, `${m.label} (${m.groupLabel})`);
    for (const m of availableModels) map.set(m.id, `${m.label} (${m.groupLabel})`);
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [availableModels]);

  const handleSubmit = async () => {
    if (!form.name.trim()) {
      setError('任务名称不能为空');
      return;
    }
    const cron = form.cronExpr.trim().replace(/\s+/g, ' ');
    if (cron.split(' ').length !== 5) {
      setError('Cron 表达式需为标准 5 段格式（分 时 日 月 周），例如 0 9 * * *');
      return;
    }
    if (!form.prompt.trim()) {
      setError('执行提示词不能为空');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave({
        ...form,
        name: form.name.trim(),
        cronExpr: cron,
        prompt: form.prompt.trim(),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-3 overflow-hidden sm:max-w-xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>{isEditing ? `编辑自动化「${initial.name}」` : '新建定时自动化任务'}</DialogTitle>
          <DialogDescription>
            配置 Cron 触发周期与 Agent 指令，到点自动唤醒并记录运行结果与桌面通知。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-1 pt-1 pr-1.5 pb-3">
          <div className="space-y-1.5">
            <Label htmlFor="auto-name">任务名称</Label>
            <Input
              id="auto-name"
              value={form.name}
              placeholder="例如：每日仓库健康巡检"
              onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
            />
          </div>

          <div className="space-y-2">
            <Label>调度周期预设</Label>
            <div className="flex flex-wrap gap-1.5">
              {CRON_PRESETS.map((preset) => {
                const selected = !customMode && form.cronExpr.trim() === preset.expr;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setCustomMode(false);
                      setForm((prev) => ({ ...prev, cronExpr: preset.expr }));
                    }}
                    className={cn(
                      'claw-press rounded-md border px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      selected
                        ? 'border-primary/45 bg-primary/12 text-primary shadow-2xs'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setCustomMode(true);
                  setTimeout(() => cronInputRef.current?.focus(), 0);
                }}
                className={cn(
                  'claw-press rounded-md border px-2.5 py-1 text-xs font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  customMode
                    ? 'border-primary/45 bg-primary/12 text-primary shadow-2xs'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                )}
              >
                自定义
              </button>
            </div>

            <div className="flex items-center gap-2">
              <Input
                ref={cronInputRef}
                id="auto-cron"
                aria-label="Cron 表达式"
                value={form.cronExpr}
                placeholder="0 9 * * 1-5"
                className="font-mono text-xs"
                onChange={(e) => {
                  setCustomMode(true);
                  setForm((prev) => ({ ...prev, cronExpr: e.target.value }));
                }}
              />
              <Badge variant="secondary" className="shrink-0 text-xs">
                {describeCronExpr(form.cronExpr)}
              </Badge>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label>绑定工作区</Label>
              <Select
                value={form.workspaceId ?? NONE_SENTINEL}
                onValueChange={(v) =>
                  setForm((prev) => ({
                    ...prev,
                    workspaceId: v === NONE_SENTINEL ? null : v,
                  }))
                }
              >
                <SelectTrigger className="gap-2 overflow-hidden pr-2 text-xs [&>span]:min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_SENTINEL}>不绑定工作区</SelectItem>
                  {workspaces.map((ws) => (
                    <SelectItem key={ws.id} value={ws.id}>
                      {ws.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>执行 Agent</Label>
              <Select
                value={form.agentProfileId ?? NONE_SENTINEL}
                onValueChange={(v) =>
                  setForm((prev) => ({
                    ...prev,
                    agentProfileId: v === NONE_SENTINEL ? null : v,
                  }))
                }
              >
                <SelectTrigger className="gap-2 overflow-hidden pr-2 text-xs [&>span]:min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_SENTINEL}>默认工作台助手</SelectItem>
                  {agents.map((agent) => (
                    <SelectItem key={agent.id} value={agent.id}>
                      {agent.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>模型覆盖</Label>
              <Select
                value={form.model ?? NONE_SENTINEL}
                onValueChange={(v) =>
                  setForm((prev) => ({
                    ...prev,
                    model: v === NONE_SENTINEL ? null : v,
                  }))
                }
              >
                <SelectTrigger className="gap-2 overflow-hidden pr-2 text-xs [&>span]:min-w-0 [&>span]:truncate">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_SENTINEL}>跟随 Agent/默认</SelectItem>
                  {modelOptions.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="auto-prompt">定时执行指令 (Prompt)</Label>
            <Textarea
              id="auto-prompt"
              value={form.prompt}
              placeholder="例如：检查当前工作区 git status、最近改动与未决 TODO，生成一份简明早报。"
              className="min-h-20 text-xs leading-relaxed"
              onChange={(e) => setForm((prev) => ({ ...prev, prompt: e.target.value }))}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border bg-muted/20 px-3 py-2">
            <div>
              <p className="text-xs font-medium">保存后立即启用调度</p>
              <p className="text-[11px] text-muted-foreground">
                停用时不会触发 Cron，但仍可随时手动点击「立即运行」。
              </p>
            </div>
            <Switch
              aria-label="启用调度"
              checked={form.enabled}
              onCheckedChange={(enabled) => setForm((prev) => ({ ...prev, enabled }))}
            />
          </div>
        </div>

        {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}

        <DialogFooter className="mt-1 shrink-0 border-t border-border/70 bg-background pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={saving}>
            {saving && <Spinner size="sm" />}
            {isEditing ? '保存修改' : '创建任务'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Claw 2.0 定时 Cron Agent 自动化任务与运行历史工作台。
 */
export function AutomationsView() {
  const tasks = useAutomationsStore((s) => s.tasks);
  const runs = useAutomationsStore((s) => s.runs);
  const runningIds = useAutomationsStore((s) => s.runningIds);
  const hydrated = useAutomationsStore((s) => s.hydrated);
  const loading = useAutomationsStore((s) => s.loading);
  const storeError = useAutomationsStore((s) => s.error);
  const hydrate = useAutomationsStore((s) => s.hydrate);
  const upsertTask = useAutomationsStore((s) => s.upsertTask);
  const toggleTask = useAutomationsStore((s) => s.toggleTask);
  const deleteTask = useAutomationsStore((s) => s.deleteTask);
  const loadRuns = useAutomationsStore((s) => s.loadRuns);
  const markRunning = useAutomationsStore((s) => s.markRunning);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const setActiveWorkspace = useWorkspacesStore((s) => s.setActiveWorkspace);
  const agents = useAgentsStore((s) => s.profiles);
  const agentsHydrated = useAgentsStore((s) => s.hydrated);
  const hydrateAgents = useAgentsStore((s) => s.hydrate);
  const setActiveProfile = useAgentsStore((s) => s.setActiveProfile);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorInitial, setEditorInitial] = useState<AutomationInput>(emptyAutomationForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingTask, setDeletingTask] = useState<AutomationTask | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastRunBanner, setLastRunBanner] = useState<{
    taskName: string;
    summary: string;
    conversationId: string | null;
  } | null>(null);

  useEffect(() => {
    if (!hydrated) void hydrate();
    if (!agentsHydrated) void hydrateAgents();
  }, [agentsHydrated, hydrate, hydrateAgents, hydrated]);

  const workspaceById = useMemo(
    () => new Map(workspaces.map((w) => [w.id, w])),
    [workspaces],
  );
  const agentById = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents],
  );
  const taskById = useMemo(
    () => new Map(tasks.map((t) => [t.id, t])),
    [tasks],
  );

  const selectedTask = useMemo(
    () => (selectedTaskId ? taskById.get(selectedTaskId) ?? null : null),
    [selectedTaskId, taskById],
  );

  const visibleRuns = useMemo(() => {
    if (!selectedTask) return runs;
    return runs.filter((r) => r.automationId === selectedTask.id);
  }, [runs, selectedTask]);

  const enabledCount = useMemo(
    () => tasks.filter((t) => t.enabled).length,
    [tasks],
  );

  const openCreate = () => {
    setEditingId(null);
    setEditorInitial(emptyAutomationForm());
    setEditorOpen(true);
  };

  const openEdit = (task: AutomationTask) => {
    setEditingId(task.id);
    setEditorInitial(formFromTask(task));
    setEditorOpen(true);
  };

  const openConversationById = async (conversationId: string) => {
    setActionError(null);
    try {
      const conv = await conversationApi.get(conversationId).catch(() => null);
      if (!conv) {
        setActionError('未找到该运行关联的会话记录（可能已被删除）');
        return;
      }
      useConversationsStore.getState().upsert(conv);
      useConversationsStore.getState().setCurrent(conv.id);
      if (conv.workspace_id && workspaceById.has(conv.workspace_id)) {
        setActiveWorkspace(conv.workspace_id);
      }
      if (conv.agent_profile_id && agentById.has(conv.agent_profile_id)) {
        setActiveProfile(conv.agent_profile_id);
      }
      const msgs = await messageApi.list(conv.id).catch(() => []);
      useChatStore.getState().setConversation(conv.id, msgs.map(restoreMessage));
      setActiveNavView('chat');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunNow = async (task: AutomationTask) => {
    if (runningIds.includes(task.id)) return;
    setActionError(null);
    setLastRunBanner(null);
    markRunning(task.id, true);

    try {
      const result = await executeAutomationTask(task);
      await Promise.all([
        loadRuns(selectedTask?.id ?? null, 50).catch(() => []),
        hydrate({ force: true }).catch(() => undefined),
      ]);
      if (!result.ok) {
        setActionError(result.summary || `自动化任务「${task.name}」执行失败`);
      } else {
        setLastRunBanner({
          taskName: task.name,
          summary: result.summary,
          conversationId: result.conversationId,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setActionError(msg);
      await loadRuns(selectedTask?.id ?? null, 50).catch(() => []);
    } finally {
      markRunning(task.id, false);
    }
  };

  const handleOpenRunConversation = async (run: AutomationRun) => {
    if (!run.conversationId) return;
    await openConversationById(run.conversationId);
  };

  return (
    <div className="claw-view-enter flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <CalendarClockIcon className="size-4 shrink-0 text-primary" />
          <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
            定时自动化工作台
          </h1>
          <Badge variant="secondary" className="shrink-0 px-1.5 py-0.5 text-[11px] tabular-nums">
            {enabledCount} / {tasks.length} 个任务已启用
          </Badge>
          <p className="hidden lg:inline min-w-0 truncate text-xs text-muted-foreground">
            本机 Cron 引擎定时唤醒指定 Agent 与工作区执行巡检、摘要与审计任务
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="claw-press h-8 text-xs"
            onClick={() => void hydrate({ force: true })}
            disabled={loading}
          >
            {loading ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
            刷新
          </Button>
          <Button size="sm" className="claw-press h-8 text-xs" onClick={openCreate}>
            <PlusIcon className="size-3.5" />
            新建自动化
          </Button>
        </div>
      </header>

      {(actionError || storeError) && (
        <div
          role="alert"
          className="claw-panel-enter mx-5 mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {actionError ?? storeError}
        </div>
      )}

      {lastRunBanner && (
        <div
          role="status"
          className="claw-panel-enter mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="shrink-0 font-medium">「{lastRunBanner.taskName}」执行完成：</span>
            <span className="min-w-0 truncate">{lastRunBanner.summary}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {lastRunBanner.conversationId && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="claw-press h-6 px-2 text-[11px] text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                onClick={() => void openConversationById(lastRunBanner.conversationId!)}
              >
                打开关联会话
                <ArrowUpRightIcon className="size-3" />
              </Button>
            )}
            <button
              type="button"
              aria-label="关闭执行结果提示"
              onClick={() => setLastRunBanner(null)}
              className="rounded p-0.5 text-emerald-700/70 hover:bg-emerald-500/15 hover:text-emerald-800 dark:text-emerald-300"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>
      )}

      <div className="grid min-h-0 w-full flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:overflow-hidden">
        {/* 任务列表 */}
        <section className="flex min-h-0 flex-col p-1 lg:overflow-y-auto lg:pr-1.5">
          {loading && tasks.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
              <Spinner size="sm" />
              正在加载自动化任务...
            </div>
          ) : tasks.length === 0 ? (
            <div className="claw-panel-enter flex flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center">
              <CalendarClockIcon className="size-9 text-muted-foreground/40" />
              <p className="mt-3 text-sm font-medium">暂无定时自动化任务</p>
              <p className="mt-1 text-xs text-muted-foreground">
                创建每日早报、仓库健康巡检或依赖安全周报，让 Agent 按计划静默执行。
              </p>
              <Button size="sm" className="claw-press mt-4" onClick={openCreate}>
                <PlusIcon className="size-4" />
                新建自动化
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              {tasks.map((task) => {
                const isRunning = runningIds.includes(task.id);
                const ws = task.workspaceId ? workspaceById.get(task.workspaceId) : null;
                const agent = task.agentProfileId ? agentById.get(task.agentProfileId) : null;
                const isFocused = selectedTask?.id === task.id;

                return (
                  <article
                    key={task.id}
                    className={cn(
                      'claw-panel-enter rounded-xl border bg-card p-4 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-sm',
                      isFocused && 'border-primary/60 shadow-xs ring-1 ring-primary/20',
                      !task.enabled && 'opacity-75',
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedTaskId((cur) => (cur === task.id ? null : task.id))
                            }
                            className="claw-press truncate text-left text-sm font-semibold transition-colors hover:text-primary"
                          >
                            {task.name}
                          </button>
                          <StatusBadge status={isRunning ? 'running' : task.lastStatus} />
                          <span className="inline-flex items-center gap-1 rounded border border-primary/20 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-primary">
                            <ClockIcon className="size-3" />
                            <span>{describeCronExpr(task.cronExpr)}</span>
                            <code className="ml-1 font-mono text-[10px] opacity-80">
                              {task.cronExpr}
                            </code>
                          </span>
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                          {ws && (
                            <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-2 py-0.5 text-muted-foreground">
                              <FolderOpenIcon className="size-3" />
                              {ws.name}
                            </span>
                          )}
                          {agent && (
                            <span className="inline-flex items-center gap-1 rounded border bg-muted/40 px-2 py-0.5 text-muted-foreground">
                              <BotIcon className="size-3 text-primary/80" />
                              <span>{agent.name}</span>
                            </span>
                          )}
                          {task.model && (
                            <span className="rounded border bg-muted/30 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {task.model}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="claw-press h-8 text-xs"
                          disabled={isRunning}
                          onClick={() => void handleRunNow(task)}
                        >
                          {isRunning ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
                          立即运行
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="claw-press"
                          aria-label={`编辑任务 ${task.name}`}
                          onClick={() => openEdit(task)}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="claw-press"
                          aria-label={`删除任务 ${task.name}`}
                          onClick={() => setDeletingTask(task)}
                        >
                          <Trash2Icon className="size-3.5 text-muted-foreground transition-colors hover:text-destructive" />
                        </Button>
                        <Switch
                          aria-label={`启用任务 ${task.name}`}
                          checked={task.enabled}
                          onCheckedChange={() => void toggleTask(task.id)}
                        />
                      </div>
                    </div>

                    <p className="mt-3 line-clamp-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs leading-relaxed text-foreground/90">
                      {task.prompt}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                      <span>上次运行：{formatDateTime(task.lastRunAt)}</span>
                      <span>
                        下次计划：{task.enabled ? formatDateTime(task.nextRunAt) : '已暂停'}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* 运行历史时间线 */}
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="shrink-0 text-sm font-semibold">运行历史时间线</h2>
              <span
                key={selectedTask?.id ?? 'all'}
                className="claw-panel-enter min-w-0 truncate text-[11px] text-muted-foreground"
              >
                {selectedTask ? `· ${selectedTask.name}` : `· ${visibleRuns.length} 条`}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {selectedTask && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="claw-press claw-panel-enter h-7 px-2 text-[11px]"
                  onClick={() => setSelectedTaskId(null)}
                >
                  看全部
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="claw-press"
                aria-label="刷新运行历史"
                onClick={() => void loadRuns(selectedTask?.id ?? null, 50)}
              >
                <RefreshCwIcon className="size-3.5" />
              </Button>
            </div>
          </div>

          <div
            key={selectedTask?.id ?? 'empty'}
            className="claw-panel-enter min-h-0 flex-1 overflow-y-auto p-4"
          >
            {visibleRuns.length === 0 ? (
              <div className="py-12 text-center text-xs text-muted-foreground">
                暂无运行记录，点击任意任务的「立即运行」进行验证。
              </div>
            ) : (
              <ol className="relative space-y-4 border-l border-border pl-4">
                {visibleRuns.map((run) => {
                  const taskName = taskById.get(run.automationId)?.name ?? '已删除任务';
                  const dotClass =
                    run.status === 'success'
                      ? 'bg-emerald-500'
                      : run.status === 'failed'
                        ? 'bg-destructive'
                        : 'animate-pulse bg-primary';
                  return (
                    <li key={run.id} className="claw-panel-enter relative">
                      <span
                        className={cn(
                          'absolute top-1.5 -left-[21px] size-2.5 rounded-full ring-4 ring-card transition-colors duration-200',
                          dotClass,
                        )}
                      />
                      <div className="rounded-lg border bg-muted/20 p-3 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/35 hover:bg-muted/30">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold">{taskName}</span>
                          <StatusBadge status={run.status} />
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                          <span>{formatDateTime(run.startedAt)}</span>
                          <span>耗时 {formatDuration(run.startedAt, run.finishedAt)}</span>
                        </div>
                        {run.summary && (
                          <p className="mt-2 text-xs leading-relaxed text-foreground/90">
                            {run.summary}
                          </p>
                        )}
                        {run.errorMessage && (
                          <p className="mt-2 rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-xs text-destructive">
                            {run.errorMessage}
                          </p>
                        )}
                        {run.conversationId && (
                          <div className="mt-2 flex justify-end">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="claw-press h-6 px-2 text-[11px] text-primary"
                              onClick={() => void handleOpenRunConversation(run)}
                            >
                              跳转关联会话
                              <ArrowUpRightIcon className="size-3" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </aside>
      </div>

      <AutomationEditorDialog
        open={editorOpen}
        initial={editorInitial}
        isEditing={Boolean(editingId)}
        onOpenChange={setEditorOpen}
        onSave={async (input) => {
          await upsertTask(input);
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingTask)}
        onOpenChange={(open) => {
          if (!open) setDeletingTask(null);
        }}
        title={`删除自动化任务「${deletingTask?.name ?? ''}」`}
        description="会同时删除该任务的定时调度配置和历史运行记录。"
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (deletingTask) {
            await deleteTask(deletingTask.id);
            if (selectedTaskId === deletingTask.id) setSelectedTaskId(null);
            setDeletingTask(null);
          }
        }}
      />
    </div>
  );
}
