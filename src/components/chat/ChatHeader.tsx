import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  Minimize2Icon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PlusIcon,
  SearchIcon,
  Share2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TagIcon,
  XIcon,
  ZapIcon,
} from 'lucide-react';

import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { useModelSelection } from '@/hooks/useModelSelection';
import { useAgentsStore } from '@/stores/agents';
import { useApprovalsStore } from '@/stores/approvals';
import { useArtifactsStore } from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import { formatCompactTokens, getContextUsageSummary } from '@/lib/compaction';
import {
  OPEN_EXPORT_DIALOG_EVENT,
  type ConversationExportFormat,
  type OpenExportDialogDetail,
} from '@/lib/conversation-export-events';
import {
  MAX_TAGS_PER_CONVERSATION,
  PRESET_CONVERSATION_TAGS,
  addConversationTag,
  getTagToneClass,
  parseConversationTags,
  serializeConversationTags,
  toggleConversationTag,
} from '@/lib/conversation-tags';
import { formatModelDisplayLabel } from '@/lib/model-routing';
import { cn } from '@/lib/utils';
import { isCustomProviderId, type ModelInfo } from '@/types/providers';
import type { ApprovalMode } from '@/types/workstation';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const ExportShareDialog = lazy(() =>
  import('@/components/chat/ExportShareDialog').then((m) => ({
    default: m.ExportShareDialog,
  })),
);

interface ChatHeaderProps {
  sidebarCollapsed?: boolean;
  onExpandSidebar?: () => void;
}

interface ApprovalModeMeta {
  value: ApprovalMode;
  label: string;
  description: string;
  icon: typeof ShieldIcon;
}

const APPROVAL_MODES: readonly ApprovalModeMeta[] = [
  {
    value: 'read-only',
    label: '只读',
    description: '仅允许读文件、检索与联网，拦截全部写入与 Shell',
    icon: ShieldIcon,
  },
  {
    value: 'ask',
    label: '询问',
    description: '文件修改与命令执行均弹出内联审批卡片确认',
    icon: ShieldAlertIcon,
  },
  {
    value: 'workspace-auto',
    label: '工作区自动',
    description: '自动放行当前工作区内的文件写入，Shell 仍需审批',
    icon: ShieldCheckIcon,
  },
  {
    value: 'full-auto',
    label: '全自动',
    description: '自动执行所有工具与 Shell 命令（仅限可信沙箱）',
    icon: ZapIcon,
  },
];

function filterGroupedModels(
  grouped: Record<string, ModelInfo[]>,
  rawQuery: string,
): Record<string, ModelInfo[]> {
  const query = rawQuery.trim().toLocaleLowerCase();
  if (!query) return grouped;
  return Object.fromEntries(
    Object.entries(grouped).map(([group, models]) => [
      group,
      models.filter((model) =>
        `${model.label} ${model.id} ${model.provider} ${model.groupLabel} ${group}`
          .toLocaleLowerCase()
          .includes(query),
      ),
    ]),
  );
}

function ContextRing({
  percent,
  warn,
  danger,
}: {
  percent: number;
  warn: boolean;
  danger: boolean;
}) {
  const radius = 5;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="shrink-0 -rotate-90"
    >
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        className="opacity-20"
      />
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        className={cn(
          'transition-[stroke-dashoffset,color] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]',
          danger
            ? 'text-rose-500'
            : warn
              ? 'text-amber-500'
              : 'text-primary',
        )}
      />
    </svg>
  );
}

/**
 * 52px 静谧对话头部（Model Switcher + Agent Pill + Approval + Context Popover + Canvas）
 */
export function ChatHeader({
  sidebarCollapsed = false,
  onExpandSidebar,
}: ChatHeaderProps) {
  const conv = useConversations();
  const { compactConversation, isStreaming } = useChat();
  const messages = useChatStore((s) => s.messages);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const defaultApprovalMode = useSettingsStore((s) => s.defaultApprovalMode);
  const setDefaultApprovalMode = useSettingsStore((s) => s.setDefaultApprovalMode);

  const agents = useAgentsStore((s) => s.profiles);
  const storeActiveProfileId = useAgentsStore((s) => s.activeProfileId);
  const setActiveProfile = useAgentsStore((s) => s.setActiveProfile);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const updateWorkspace = useWorkspacesStore((s) => s.updateWorkspace);

  const rightCanvasOpen = useWorkstationStore((s) => s.rightCanvasOpen);
  const toggleRightCanvas = useWorkstationStore((s) => s.toggleRightCanvas);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const openSettings = useWorkstationStore((s) => s.openSettings);

  const artifactsByConversation = useArtifactsStore((s) => s.byConversation);
  const checkpointsByConversation = useCheckpointsStore((s) => s.byConversation);
  const shellRuns = useApprovalsStore((s) => s.shellRuns);

  const current = conv.current;
  const model = current?.model ?? defaultModel;

  const activeWorkspace =
    workspaces.find((w) => w.id === (current?.workspace_id ?? activeWorkspaceId)) ??
    null;

  const effectiveProfileId = current?.agent_profile_id ?? storeActiveProfileId;
  const activeProfile =
    agents.find((a) => a.id === effectiveProfileId) ?? null;

  const approvalMode: ApprovalMode =
    current?.approval_mode ?? activeWorkspace?.approvalMode ?? defaultApprovalMode;
  const approvalMeta =
    APPROVAL_MODES.find((m) => m.value === approvalMode) ?? APPROVAL_MODES[1]!;
  const ApprovalIcon = approvalMeta.icon;

  const [agentOpen, setAgentOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [customTagInput, setCustomTagInput] = useState('');
  const [tagHint, setTagHint] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportMounted, setExportMounted] = useState(false);
  if (exportOpen && !exportMounted) {
    setExportMounted(true);
  }
  const [exportFocusMessageId, setExportFocusMessageId] = useState<string | null>(null);
  const [exportDefaultFormat, setExportDefaultFormat] =
    useState<ConversationExportFormat>('image');
  const [compacting, setCompacting] = useState(false);

  const currentTags = useMemo(
    () => parseConversationTags(current?.tags),
    [current?.tags],
  );
  const customOnlyTags = useMemo(() => {
    const presetSet = new Set<string>(PRESET_CONVERSATION_TAGS);
    return currentTags.filter((tag) => !presetSet.has(tag));
  }, [currentTags]);

  // 监听来自 MessageItem / ConversationList 的跨组件导出弹窗触发事件
  useEffect(() => {
    const handleOpenExportEvent = (event: Event) => {
      const detail = (event as CustomEvent<OpenExportDialogDetail | undefined>).detail;
      setExportFocusMessageId(detail?.messageId ?? null);
      setExportDefaultFormat(detail?.defaultFormat ?? 'image');
      setExportOpen(true);
    };
    window.addEventListener(OPEN_EXPORT_DIALOG_EVENT, handleOpenExportEvent);
    return () => {
      window.removeEventListener(OPEN_EXPORT_DIALOG_EVENT, handleOpenExportEvent);
    };
  }, []);

  const update = async (patch: Parameters<typeof conv.update>[0]) => {
    if (!current) return;
    await conv.update(patch);
  };

  const handleToggleTag = async (tag: string) => {
    if (!current) return;
    const isAlreadySelected = currentTags.some(
      (item) => item.toLocaleLowerCase() === tag.toLocaleLowerCase(),
    );
    if (!isAlreadySelected && currentTags.length >= MAX_TAGS_PER_CONVERSATION) {
      setTagHint(`每个会话最多添加 ${MAX_TAGS_PER_CONVERSATION} 个标签`);
      return;
    }
    setTagHint(null);
    const nextTags = toggleConversationTag(currentTags, tag);
    await update({ id: current.id, tags: serializeConversationTags(nextTags) });
  };

  const handleAddCustomTag = async () => {
    if (!current) return;
    const res = addConversationTag(currentTags, customTagInput);
    if (!res.added) {
      if (res.reason === 'duplicate') {
        setTagHint('该标签已存在');
      } else if (res.reason === 'limit') {
        setTagHint(`每个会话最多添加 ${MAX_TAGS_PER_CONVERSATION} 个标签`);
      }
      return;
    }
    setCustomTagInput('');
    setTagHint(null);
    await update({ id: current.id, tags: serializeConversationTags(res.tags) });
  };

  const contextUsage = useMemo(
    () =>
      getContextUsageSummary(messages, model, current?.system_prompt ?? undefined),
    [messages, model, current?.system_prompt],
  );

  const canvasMetrics = useMemo(() => {
    const convId = current?.id;
    const artifacts = convId ? (artifactsByConversation[convId]?.length ?? 0) : 0;
    const checkpoints = convId
      ? (checkpointsByConversation[convId] ?? []).filter((cp) => !cp.reverted).length
      : 0;
    const runs = Object.values(shellRuns);
    const activeShells = runs.filter((r) => r.status === 'running').length;
    const totalShells = runs.length;
    return {
      artifacts,
      checkpoints,
      activeShells,
      totalShells,
      badgeTotal: artifacts + checkpoints + activeShells,
    };
  }, [artifactsByConversation, checkpointsByConversation, current?.id, shellRuns]);

  const handleSelectAgent = async (profileId: string | null) => {
    setActiveProfile(profileId);
    setAgentOpen(false);
    if (current) {
      await update({ id: current.id, agent_profile_id: profileId });
    }
  };

  const handleSelectApprovalMode = async (mode: ApprovalMode) => {
    setApprovalOpen(false);
    if (current) {
      await update({ id: current.id, approval_mode: mode });
    } else if (activeWorkspace) {
      await updateWorkspace({ id: activeWorkspace.id, approvalMode: mode });
    } else {
      setDefaultApprovalMode(mode);
    }
  };

  const handleCompact = async () => {
    if (compacting || isStreaming || messages.length === 0) return;
    setCompacting(true);
    try {
      await compactConversation();
      setContextOpen(false);
    } catch (err) {
      console.warn('compact failed', err);
    } finally {
      setCompacting(false);
    }
  };

  const pctDisplay = `${Math.round(contextUsage.usagePercent)}%`;
  const isDanger = contextUsage.usageRatio >= 0.82;
  const isWarn = !isDanger && contextUsage.usageRatio >= 0.65;

  return (
    <>
    <header className="@container flex h-[52px] min-w-0 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background/90 px-3 backdrop-blur-sm @[520px]:gap-3 @[520px]:px-4">
      {/* 左侧：内联模型切换 + 极细分割线 + Agent 角色 + 静默会话标题 */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 @[520px]:gap-2">
        {sidebarCollapsed && onExpandSidebar && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="展开侧栏"
                onClick={onExpandSidebar}
                className="claw-press claw-panel-enter size-7 shrink-0 text-muted-foreground transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:text-foreground"
              >
                <PanelLeftOpenIcon className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>展开会话侧栏 (⌘B)</TooltipContent>
          </Tooltip>
        )}

        <HeaderModelPicker onOpenProviderSettings={() => openSettings('providers')} />

        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border/80" />

        {/* 静默 Ghost 风格 Agent 角色选择器 */}
        <Popover open={agentOpen} onOpenChange={setAgentOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="agent-profile-selector"
              aria-label={`Agent 角色：${activeProfile ? activeProfile.name : '默认助手'}`}
              title={activeProfile ? activeProfile.name : '默认助手'}
              className={cn(
                'claw-press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] @[520px]:gap-1.5 @[520px]:px-2',
                agentOpen || activeProfile
                  ? 'bg-muted/65 text-foreground'
                  : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <BotIcon className="size-3.5 shrink-0 opacity-80" />
              <span className="hidden max-w-28 truncate @[520px]:inline">
                {activeProfile ? activeProfile.name : '默认助手'}
              </span>
              <ChevronDownIcon
                className={cn(
                  'size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  agentOpen && 'rotate-180',
                )}
              />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-1.5">
            <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
              Agent 角色配置
            </div>
            <div className="max-h-64 space-y-0.5 overflow-y-auto">
              <button
                type="button"
                onClick={() => void handleSelectAgent(null)}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  !effectiveProfileId
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-muted/70',
                )}
              >
                <span
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-md border transition-colors',
                    !effectiveProfileId
                      ? 'border-primary/25 bg-primary/12 text-primary dark:bg-primary/18'
                      : 'border-border/70 bg-surface-subtle text-muted-foreground',
                  )}
                >
                  <BotIcon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">默认助手</div>
                  <div className="truncate text-[10px] text-muted-foreground">
                    使用全部启用工具与工作区规则
                  </div>
                </div>
                {!effectiveProfileId && (
                  <CheckIcon className="size-3.5 shrink-0 text-primary" />
                )}
              </button>
              {agents.map((profile) => {
                const selected = profile.id === effectiveProfileId;
                const rawAvatar = profile.avatar?.trim() ?? '';
                const useBotFallback = !rawAvatar || rawAvatar === '🤖';
                return (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => void handleSelectAgent(profile.id)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                      selected
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-muted/70',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors',
                        selected
                          ? 'border-primary/25 bg-primary/12 text-accent-foreground dark:bg-primary/18'
                          : 'border-border/70 bg-surface-subtle text-foreground/80',
                      )}
                    >
                      {useBotFallback ? (
                        <BotIcon className="size-3.5 text-primary" />
                      ) : (
                        rawAvatar
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{profile.name}</div>
                      <div className="truncate text-[10px] text-muted-foreground">
                        {profile.description || `${profile.enabledTools.length} 工具`}
                      </div>
                    </div>
                    {selected && (
                      <CheckIcon className="size-3.5 shrink-0 text-primary" />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 border-t pt-1">
              <button
                type="button"
                onClick={() => {
                  setAgentOpen(false);
                  setActiveNavView('agents');
                }}
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs text-accent-foreground hover:bg-accent"
              >
                <span>管理 Agent 与 Skills</span>
                <ArrowRightIcon className="size-3" />
              </button>
            </div>
          </PopoverContent>
        </Popover>

        {/* 宽度充裕时静默展示当前会话标题（低于 640px 容器宽度隐藏以保护模型名可读性） */}
        {current?.title && (
          <div className="hidden min-w-0 flex-1 items-center gap-2 @[640px]:flex">
            <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">
              ·
            </span>
            <span
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground/85"
              title={current.title}
            >
              {current.title}
            </span>
          </div>
        )}
      </div>

      {/* 右侧：静默审批模式 + 会话标签 + 导出分享 + 上下文占比 Popover + 右侧工作画布开关 */}
      <div className="flex shrink-0 items-center gap-1 @[520px]:gap-1.5">
        {/* 会话标签 Popover */}
        <Popover
          open={tagsOpen}
          onOpenChange={(nextOpen) => {
            setTagsOpen(nextOpen);
            if (!nextOpen) {
              setCustomTagInput('');
              setTagHint(null);
            }
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="chat-tags-trigger"
              aria-label="管理会话标签"
              title={
                currentTags.length > 0
                  ? `会话标签：${currentTags.join('、')}`
                  : '管理会话标签'
              }
              disabled={!current}
              className={cn(
                'claw-press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] disabled:pointer-events-none disabled:opacity-45 @[520px]:px-2',
                tagsOpen || currentTags.length > 0
                  ? 'border-border bg-muted/65 text-foreground'
                  : 'border-border/80 bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <TagIcon className="size-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[680px]:inline">标签</span>
              {currentTags.length > 0 && (
                <span className="tabular-nums inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 text-[10px] font-semibold text-accent-foreground">
                  {currentTags.length}
                </span>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">会话标签</span>
              <span className="tabular-nums text-[11px] text-muted-foreground">
                {currentTags.length} / {MAX_TAGS_PER_CONVERSATION}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {PRESET_CONVERSATION_TAGS.map((tag) => {
                const active = currentTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void handleToggleTag(tag)}
                    className={cn(
                      'claw-press inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-all',
                      active
                        ? getTagToneClass(tag)
                        : 'border-border/75 bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    )}
                  >
                    {active && <CheckIcon className="size-2.5 shrink-0" />}
                    <span>{tag}</span>
                  </button>
                );
              })}
            </div>

            {customOnlyTags.length > 0 && (
              <div className="space-y-1 border-t border-border/60 pt-2">
                <div className="text-[10px] font-medium text-muted-foreground">
                  自定义标签
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {customOnlyTags.map((tag) => (
                    <span
                      key={tag}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium',
                        getTagToneClass(tag),
                      )}
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        aria-label={`移除标签 ${tag}`}
                        onClick={() => void handleToggleTag(tag)}
                        className="rounded-sm opacity-75 transition-opacity hover:opacity-100"
                      >
                        <XIcon className="size-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-1.5 border-t border-border/60 pt-2">
              <Input
                value={customTagInput}
                onChange={(e) => {
                  setCustomTagInput(e.target.value);
                  if (tagHint) setTagHint(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleAddCustomTag();
                  }
                }}
                placeholder="输入自定义标签，回车添加"
                aria-label="输入自定义标签"
                maxLength={24}
                className="h-7 flex-1 text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="添加自定义标签"
                disabled={!customTagInput.trim()}
                onClick={() => void handleAddCustomTag()}
                className="h-7 px-2 text-xs"
              >
                <PlusIcon className="size-3.5" />
              </Button>
            </div>

            {tagHint && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                {tagHint}
              </p>
            )}
          </PopoverContent>
        </Popover>

        {/* 导出 / 分享当前会话按钮 */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="chat-export-trigger"
              aria-label="导出或分享当前会话"
              onClick={() => {
                setExportFocusMessageId(null);
                setExportDefaultFormat('image');
                setExportOpen(true);
              }}
              className="claw-press h-7 shrink-0 gap-1 rounded-lg border border-border/80 px-1.5 text-xs text-muted-foreground transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-muted/60 hover:text-foreground @[520px]:px-2"
            >
              <Share2Icon className="size-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[680px]:inline">
                导出
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>导出或分享当前会话（长图 / MD / HTML）</TooltipContent>
        </Tooltip>

        {/* 审批策略 Pill（仅全自动显示温和琥珀提醒，其余保持静默中性） */}
        <Popover open={approvalOpen} onOpenChange={setApprovalOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="approval-mode-pill"
              aria-label={`审批模式：${approvalMeta.label}`}
              title={`审批模式：${approvalMeta.label}`}
              className={cn(
                'claw-press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] @[520px]:px-2',
                approvalMode === 'full-auto'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300'
                  : approvalOpen
                    ? 'border-border bg-muted/65 text-foreground'
                    : 'border-border/80 bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <ApprovalIcon className="size-3 shrink-0" />
              <span className="hidden whitespace-nowrap @[520px]:inline">
                {approvalMeta.label}
              </span>
              <ChevronDownIcon
                className={cn(
                  'size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  approvalOpen && 'rotate-180',
                )}
              />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 p-1.5">
            <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
              工具与 Shell 审批模式
            </div>
            <div className="space-y-0.5">
              {APPROVAL_MODES.map((item) => {
                const Icon = item.icon;
                const active = item.value === approvalMode;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => void handleSelectApprovalMode(item.value)}
                    className={cn(
                      'flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-xs transition-colors',
                      active
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-muted/70',
                    )}
                  >
                    <Icon className="mt-0.5 size-3.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 font-medium">
                        <span>{item.label}</span>
                        {active && (
                          <CheckIcon className="size-3 text-primary" />
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                        {item.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>

        {/* 紧凑上下文仪表 Pill + 详细 Token & /compact Popover */}
        <Popover open={contextOpen} onOpenChange={setContextOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="context-window-meter"
              aria-label={`上下文窗口用量 ${pctDisplay}`}
              className={cn(
                'claw-press inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] @[520px]:gap-1.5 @[520px]:px-2',
                contextUsage.shouldRecommendCompact
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300'
                  : contextOpen
                    ? 'border-border bg-muted/65 text-foreground'
                    : 'border-border/80 bg-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <ContextRing
                percent={contextUsage.usagePercent}
                warn={isWarn}
                danger={isDanger}
              />
              <span className="tabular-nums whitespace-nowrap text-[11px]">
                {pctDisplay}
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 space-y-3 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                上下文窗口
              </span>
              <span className="tabular-nums font-mono text-[11px] font-medium text-muted-foreground">
                {pctDisplay}
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    isDanger
                      ? 'bg-rose-500'
                      : isWarn
                        ? 'bg-amber-500'
                        : 'bg-primary',
                  )}
                  style={{
                    width: `${Math.max(2, Math.min(100, contextUsage.usagePercent))}%`,
                  }}
                />
              </div>
              <div className="tabular-nums flex items-center justify-between text-[11px] text-muted-foreground">
                <span>
                  估算 {formatCompactTokens(contextUsage.estimatedTokens)} tokens
                </span>
                <span>
                  上限 {formatCompactTokens(contextUsage.maxContextTokens)}
                </span>
              </div>
            </div>

            {contextUsage.shouldRecommendCompact && (
              <p className="rounded-md bg-amber-500/10 px-2 py-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300">
                当前上下文占用较高，建议执行压缩以保持推理精度与响应速度。
              </p>
            )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="压缩上下文"
              disabled={compacting || isStreaming || messages.length === 0}
              onClick={() => void handleCompact()}
              className="h-8 w-full justify-center gap-1.5 text-xs"
            >
              {compacting ? (
                <Spinner size="sm" className="size-3.5" />
              ) : (
                <Minimize2Icon className="size-3.5" />
              )}
              <span>{compacting ? '正在压缩…' : '一键压缩 (/compact)'}</span>
            </Button>
          </PopoverContent>
        </Popover>

        {/* 右侧工作画布开关 */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant={rightCanvasOpen ? 'secondary' : 'ghost'}
              size="sm"
              aria-label="切换右侧工作画布"
              aria-pressed={rightCanvasOpen}
              data-testid="toggle-right-canvas"
              onClick={toggleRightCanvas}
              className={cn(
                'claw-press h-7 shrink-0 gap-1 rounded-lg border px-1.5 text-xs transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] @[520px]:gap-1.5 @[520px]:px-2',
                rightCanvasOpen
                  ? 'border-transparent bg-primary/12 text-accent-foreground ring-1 ring-primary/20 hover:bg-primary/18 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30'
                  : 'border-border/80 text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <PanelRightIcon
                className={cn(
                  'size-3.5 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  rightCanvasOpen && 'scale-105',
                )}
              />
              <span className="hidden whitespace-nowrap @[520px]:inline">画布</span>
              {canvasMetrics.badgeTotal > 0 && (
                <span className="tabular-nums inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground transition-transform duration-180">
                  {canvasMetrics.badgeTotal}
                </span>
              )}
              {canvasMetrics.activeShells > 0 && (
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            右侧工作画布 (⌘⇧L) · Artifacts {canvasMetrics.artifacts} · Diff{' '}
            {canvasMetrics.checkpoints} · 终端 {canvasMetrics.totalShells}
          </TooltipContent>
        </Tooltip>
      </div>
    </header>

    {exportMounted && (
      <Suspense fallback={null}>
        <ExportShareDialog
          open={exportOpen}
          onOpenChange={setExportOpen}
          title={current?.title || '未命名会话'}
          model={model}
          messages={messages}
          focusMessageId={exportFocusMessageId}
          defaultFormat={exportDefaultFormat}
        />
      </Suspense>
    )}
    </>
  );
}

function formatModelPickerTooltip(
  selectedLabel: string,
  selectedModelInfo: ModelInfo | null,
): string {
  if (!selectedLabel) return '选择模型';
  if (!selectedModelInfo) return selectedLabel;
  const group = selectedModelInfo.groupLabel.trim();
  if (!group) return selectedLabel;
  if (selectedLabel.includes('·')) {
    return `${selectedLabel}（${group}）`;
  }
  return `${group} · ${selectedLabel}`;
}

function HeaderModelPicker({
  onOpenProviderSettings,
}: {
  onOpenProviderSettings: () => void;
}) {
  const {
    grouped,
    flat,
    hasAvailableModels,
    invalidModelId,
    selectedLabel,
    selectedModelId,
    selectModel,
  } = useModelSelection();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIndex, setHighlightIndex] = useState<number>(-1);
  const optionRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const selectedModelInfo = useMemo(
    () =>
      selectedModelId
        ? flat.find((model) => model.id === selectedModelId) ?? null
        : null,
    [flat, selectedModelId],
  );

  const displaySelectedLabel = useMemo(() => {
    if (!selectedModelId) return '选择模型';
    if (selectedLabel && selectedLabel !== selectedModelId) {
      return selectedLabel;
    }
    return formatModelDisplayLabel(selectedModelId);
  }, [selectedLabel, selectedModelId]);

  const invalidDisplayLabel = useMemo(
    () => (invalidModelId ? formatModelDisplayLabel(invalidModelId) : null),
    [invalidModelId],
  );

  const triggerTooltip = invalidDisplayLabel
    ? `当前会话模型不可用：${invalidDisplayLabel}`
    : formatModelPickerTooltip(
        selectedModelId ? displaySelectedLabel : '',
        selectedModelInfo,
      );

  const filteredGrouped = useMemo(
    () => filterGroupedModels(grouped, query),
    [grouped, query],
  );

  const { flatFilteredModels, groupEntries } = useMemo(() => {
    const flatItems: ModelInfo[] = [];
    const groups: Array<{
      group: string;
      models: Array<{ item: ModelInfo; flatIndex: number }>;
      isAllCustom: boolean;
    }> = [];
    for (const [group, models] of Object.entries(filteredGrouped)) {
      if (models.length === 0) continue;
      const mapped = models.map((item) => {
        const flatIndex = flatItems.length;
        flatItems.push(item);
        return { item, flatIndex };
      });
      groups.push({
        group,
        models: mapped,
        isAllCustom: models.every((m) => isCustomProviderId(m.provider)),
      });
    }
    return { flatFilteredModels: flatItems, groupEntries: groups };
  }, [filteredGrouped]);

  const hasFilteredModels = flatFilteredModels.length > 0;

  // 打开弹窗或搜索词变化时，初始化键盘高亮项（优先定位到当前选中模型）
  useEffect(() => {
    if (!open) return;
    optionRefs.current = {};
    if (flatFilteredModels.length === 0) {
      setHighlightIndex(-1);
      return;
    }
    if (query.trim()) {
      setHighlightIndex(0);
      return;
    }
    const currentIdx = flatFilteredModels.findIndex(
      (item) => item.id === selectedModelId,
    );
    setHighlightIndex(currentIdx >= 0 ? currentIdx : 0);
  }, [open, query, flatFilteredModels, selectedModelId]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setQuery('');
      setHighlightIndex(-1);
    }
  };

  const handleSelect = (modelId: string) => {
    selectModel(modelId);
    setOpen(false);
    setQuery('');
    setHighlightIndex(-1);
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!hasFilteredModels || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next =
        highlightIndex < 0
          ? 0
          : (highlightIndex + 1) % flatFilteredModels.length;
      setHighlightIndex(next);
      optionRefs.current[next]?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        highlightIndex <= 0
          ? flatFilteredModels.length - 1
          : highlightIndex - 1;
      setHighlightIndex(next);
      optionRefs.current[next]?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target =
        flatFilteredModels[highlightIndex >= 0 ? highlightIndex : 0];
      if (target) {
        handleSelect(target.id);
      }
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="header-model-picker"
          aria-label="切换模型"
          title={triggerTooltip}
          className={cn(
            'claw-press group inline-flex h-8 min-w-[116px] max-w-[210px] items-center gap-1.5 rounded-lg px-2 text-left text-sm font-semibold tracking-tight transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
            open ? 'bg-muted/75 text-foreground' : 'text-foreground hover:bg-muted/70',
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full transition-colors duration-200',
              invalidModelId
                ? 'bg-amber-500'
                : hasAvailableModels
                  ? 'bg-primary'
                  : 'bg-muted-foreground/40',
            )}
          />
          <span className="min-w-0 flex-1 truncate">{displaySelectedLabel}</span>
          <ChevronDownIcon
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180',
              open && 'rotate-180',
            )}
          />
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-[340px] max-w-[calc(100vw-2rem)] p-2">
        <div className="relative mb-2">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="搜索模型或 Provider… (↑↓ ↵)"
            aria-label="搜索模型"
            className="h-8 pl-8 text-xs"
            autoComplete="off"
          />
        </div>

        {invalidDisplayLabel && (
          <div className="mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
            当前会话模型不可用：{invalidDisplayLabel}
          </div>
        )}

        <div
          data-testid="header-model-list"
          className="max-h-72 overflow-y-auto overscroll-contain pr-1"
        >
          {hasFilteredModels ? (
            <div className="space-y-2">
              {groupEntries.map(({ group, models, isAllCustom }) => (
                <div key={group} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    <span className="truncate">{group}</span>
                    <span className="shrink-0 text-[10px] font-normal text-muted-foreground/75">
                      {isAllCustom ? '自定义平台' : '内置平台'}
                    </span>
                  </div>
                  {models.map(({ item, flatIndex }) => {
                    const isCustom = isCustomProviderId(item.provider);
                    const showProviderTag = !isCustom && item.label === item.id;
                    const rowTooltip = formatModelPickerTooltip(item.label, item);
                    const isHighlighted = flatIndex === highlightIndex;
                    const isSelected = item.id === selectedModelId;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          optionRefs.current[flatIndex] = el;
                        }}
                        type="button"
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        title={rowTooltip}
                        onMouseEnter={() => setHighlightIndex(flatIndex)}
                        className={cn(
                          'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors',
                          isSelected
                            ? 'bg-accent font-medium text-accent-foreground'
                            : isHighlighted
                              ? 'bg-muted/85 text-foreground'
                              : 'hover:bg-accent hover:text-accent-foreground',
                        )}
                        onClick={() => handleSelect(item.id)}
                      >
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {showProviderTag && (
                          <span className="shrink-0 rounded border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                            {item.groupLabel}
                          </span>
                        )}
                        {item.supportsThinking && (
                          <span className="shrink-0 rounded bg-primary/12 px-1.5 py-0.5 text-[10px] font-normal text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30">
                            思考
                          </span>
                        )}
                        {isSelected && (
                          <CheckIcon className="size-3.5 shrink-0 text-primary" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className="px-2 py-6 text-center text-xs text-muted-foreground">
              {hasAvailableModels ? '没有匹配模型' : '尚未配置模型服务 API Key'}
            </div>
          )}
        </div>

        <div className="mt-2 border-t pt-1.5">
          <button
            type="button"
            onClick={() => {
              handleOpenChange(false);
              onOpenProviderSettings();
            }}
            className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent"
          >
            <span>前往模型服务配置</span>
            <ArrowRightIcon className="size-3.5" />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
