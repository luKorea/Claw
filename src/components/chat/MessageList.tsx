import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  BookOpenIcon,
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  Columns3Icon,
  FileCode2Icon,
  FilmIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitForkIcon,
  ImageIcon,
  RefreshCwIcon,
  Settings2Icon,
  ShieldCheckIcon,
  WrenchIcon,
  XCircleIcon,
  XIcon,
} from 'lucide-react';

import { useChat } from '@/hooks/useChat';
import { useModelSelection } from '@/hooks/useModelSelection';
import { resolveLocale } from '@/lib/i18n';
import { formatModelDisplayLabel } from '@/lib/model-routing';
import { useAgentsStore } from '@/stores/agents';
import { useApprovalsStore } from '@/stores/approvals';
import { useChatStore, type ActiveSubagentRun } from '@/stores/chat';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMediaStore } from '@/stores/media';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import { cn } from '@/lib/utils';
import {
  getProviderOfModel,
  isCustomProviderId,
  parseCustomModelId,
  type ModelInfo,
  type ProviderId,
} from '@/types/providers';

import { MessageItem } from './MessageItem';
import { ToolApprovalCard } from './ToolApprovalCard';

import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';

export const DEFAULT_VISIBLE_WINDOW = 40;
export const WINDOW_EXPAND_STEP = 40;

const STICKY_BOTTOM_THRESHOLD_PX = 48;
const STRIP_ATTACHMENT_TAG_RE =
  /<attachment\s+name="([^"]+)"[^>]*>[\s\S]*?<\/attachment>\s*/g;

export function MessageList() {
  const conversationId = useChatStore((s) => s.conversationId);
  const messages = useChatStore((s) => s.messages);
  const activeSubagents = useChatStore((s) => s.activeSubagents);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const error = useChatStore((s) => s.error);
  const pendingApprovals = useApprovalsStore((s) => s.pending);
  const locale = useSettingsStore((s) => s.locale);
  const isEn = resolveLocale(locale) === 'en-US';

  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isStickyBottomRef = useRef(true);
  const pendingScrollAnchorRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);
  const [showJump, setShowJump] = useState(false);

  // 切换会话或首条消息 ID 变化时同步重置窗口上限，避免先渲染全量旧消息再收缩
  const firstMessageId = messages[0]?.id ?? null;
  const windowScopeKey = `${conversationId ?? ''}::${firstMessageId ?? ''}`;
  const [windowState, setWindowState] = useState<{
    scopeKey: string;
    limit: number;
  }>(() => ({
    scopeKey: windowScopeKey,
    limit: DEFAULT_VISIBLE_WINDOW,
  }));
  if (windowState.scopeKey !== windowScopeKey) {
    setWindowState({
      scopeKey: windowScopeKey,
      limit: DEFAULT_VISIBLE_WINDOW,
    });
  }
  const visibleLimit =
    windowState.scopeKey === windowScopeKey
      ? windowState.limit
      : DEFAULT_VISIBLE_WINDOW;

  const hiddenCount = Math.max(0, messages.length - visibleLimit);
  const expandStep = Math.min(WINDOW_EXPAND_STEP, hiddenCount);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(-visibleLimit) : messages),
    [hiddenCount, messages, visibleLimit],
  );

  const captureScrollAnchorBeforeExpand = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    pendingScrollAnchorRef.current = {
      prevScrollHeight: viewport.scrollHeight,
      prevScrollTop: viewport.scrollTop,
    };
    isStickyBottomRef.current = false;
  }, []);

  const handleExpandEarlier = useCallback(() => {
    captureScrollAnchorBeforeExpand();
    setWindowState((prev) => {
      const currentLimit =
        prev.scopeKey === windowScopeKey ? prev.limit : DEFAULT_VISIBLE_WINDOW;
      return {
        scopeKey: windowScopeKey,
        limit: currentLimit + WINDOW_EXPAND_STEP,
      };
    });
  }, [captureScrollAnchorBeforeExpand, windowScopeKey]);

  const handleShowAll = useCallback(() => {
    captureScrollAnchorBeforeExpand();
    setWindowState({
      scopeKey: windowScopeKey,
      limit: Number.POSITIVE_INFINITY,
    });
  }, [captureScrollAnchorBeforeExpand, windowScopeKey]);

  // 展开更早消息后按新增内容高度回补 scrollTop，保持当前阅读位置不跳动
  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    if (!anchor) return;
    pendingScrollAnchorRef.current = null;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const delta = viewport.scrollHeight - anchor.prevScrollHeight;
    if (delta > 0) {
      viewport.scrollTop = anchor.prevScrollTop + delta;
    }
  }, [visibleLimit]);

  const scrollToBottom = useCallback((smooth: boolean) => {
    const viewport = viewportRef.current;
    if (viewport && viewport.scrollHeight > 0) {
      if (smooth && typeof viewport.scrollTo === 'function') {
        viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' });
      } else {
        viewport.scrollTop = viewport.scrollHeight;
      }
      return;
    }
    bottomRef.current?.scrollIntoView?.({
      behavior: smooth ? 'smooth' : 'auto',
      block: 'end',
    });
  }, []);

  // 切换会话时重新贴底、清空旧锚点并复位悬浮按钮
  useEffect(() => {
    pendingScrollAnchorRef.current = null;
    isStickyBottomRef.current = true;
    setShowJump(false);
    scrollToBottom(false);
  }, [conversationId, firstMessageId, scrollToBottom]);

  // 智能贴底：仅当用户位于底部阈值（<= 48px）内时自动跟随，流式期用瞬时 scrollTop 杜绝卡顿抖动
  useEffect(() => {
    if (!isStickyBottomRef.current) return;
    scrollToBottom(false);
  }, [
    messages,
    isStreaming,
    pendingApprovals.length,
    activeSubagents.length,
    error,
    scrollToBottom,
  ]);

  // 监听消息内容异步撑高（如 Mermaid SVG 渲染、图片加载、代码块高亮），处于贴底状态时同步追底避免误弹回底按钮
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (!isStickyBottomRef.current) return;
      scrollToBottom(false);
      setShowJump(false);
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [conversationId, scrollToBottom]);

  const handleViewportScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= STICKY_BOTTOM_THRESHOLD_PX;
    isStickyBottomRef.current = nearBottom;
    setShowJump(!nearBottom);
  }, []);

  const handleJumpToBottom = useCallback(() => {
    isStickyBottomRef.current = true;
    setShowJump(false);
    scrollToBottom(true);
  }, [scrollToBottom]);

  const isEmptyWelcomeOnly =
    messages.length === 0 &&
    activeSubagents.length === 0 &&
    pendingApprovals.length === 0;

  return (
    <div className="@container relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      <ScrollArea
        className="chat-scroll-area h-full w-full [&_[data-radix-scroll-area-viewport]>div]:!block [&_[data-radix-scroll-area-viewport]>div]:!min-w-0 [&_[data-radix-scroll-area-viewport]>div]:!w-full"
        viewportRef={viewportRef}
        onViewportScroll={handleViewportScroll}
      >
        <div
          ref={contentRef}
          key={conversationId ?? 'empty'}
          className={cn(
            'claw-panel-enter mx-auto w-full min-w-0 max-w-3xl space-y-6 px-4 @[520px]:px-6',
            isEmptyWelcomeOnly
              ? 'py-2 @[520px]:py-3'
              : 'py-5 pb-16 @[520px]:py-6 @[520px]:pb-20',
          )}
        >
          {messages.length === 0 ? (
            <EmptyState />
          ) : (
            <>
              {hiddenCount > 0 && (
                <div
                  data-testid="message-list-window-bar"
                  className="flex flex-wrap items-center justify-center gap-2 pb-1"
                >
                  <div className="inline-flex flex-wrap items-center justify-center gap-1 rounded-full border border-border/80 bg-surface-subtle/90 px-2 py-1 text-xs shadow-2xs backdrop-blur-xs">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="message-list-expand-earlier"
                      className="h-6 rounded-full px-2.5 text-xs font-medium text-foreground/90 hover:bg-background"
                      onClick={handleExpandEarlier}
                    >
                      <ChevronUpIcon className="size-3.5 text-muted-foreground" />
                      <span>
                        {isEn
                          ? `Show ${expandStep} earlier messages (${hiddenCount} hidden)`
                          : `显示更早的 ${expandStep} 条消息（剩余 ${hiddenCount} 条）`}
                      </span>
                    </Button>
                    <span aria-hidden="true" className="h-3 w-px bg-border" />
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      data-testid="message-list-show-all"
                      className="h-6 rounded-full px-2.5 text-xs text-muted-foreground hover:bg-background hover:text-foreground"
                      onClick={handleShowAll}
                    >
                      {isEn ? 'Show all' : '显示全部'}
                    </Button>
                  </div>
                </div>
              )}
              {visibleMessages.map((m) => (
                <MessageItem key={m.id} message={m} />
              ))}
            </>
          )}

          {activeSubagents.length > 0 && (
            <SubagentsBanner runs={activeSubagents} />
          )}

          {pendingApprovals.map((req) => (
            <ToolApprovalCard key={req.id} request={req} />
          ))}

          {isStreaming &&
            pendingApprovals.length === 0 &&
            messages[messages.length - 1]?.role === 'user' && (
              <div className="claw-panel-enter flex items-center gap-2 py-2 text-sm text-muted-foreground">
                <Spinner size="sm" />
                模型正在思考…
              </div>
            )}

          {error && <ChatErrorBanner error={error} />}

          <div ref={bottomRef} />
        </div>
      </ScrollArea>

      {showJump && (
        <div className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2">
          <Button
            type="button"
            variant="outline"
            size={isStreaming ? 'sm' : 'icon-sm'}
            aria-label="滚动到底部"
            data-testid="jump-to-bottom"
            className={cn(
              'claw-panel-enter claw-press pointer-events-auto rounded-full bg-background/95 shadow-md backdrop-blur-xs transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:shadow-lg',
              isStreaming && 'h-8 gap-1.5 border-primary/35 px-3 text-xs font-medium text-accent-foreground',
            )}
            onClick={handleJumpToBottom}
          >
            {isStreaming && (
              <span
                aria-hidden="true"
                className="relative flex size-2 shrink-0"
              >
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-70" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
            )}
            <ChevronDownIcon className="size-4 shrink-0" />
            {isStreaming && <span>回到底部</span>}
          </Button>
        </div>
      )}
    </div>
  );
}

interface ClassifiedChatError {
  headline: string;
  hint: string;
}

function classifyChatError(rawError: string): ClassifiedChatError {
  const normalized = rawError.trim();
  if (/\b402\b|insufficient[_ ]?balance|余额不足/i.test(normalized)) {
    return {
      headline: '当前模型服务商账户余额不足 (402)',
      hint: '可一键切换至其他已配置服务商，或在「模型服务」中停用该内置平台。',
    };
  }
  if (
    /\b401\b|invalid_api_key|unauthorized|authentication_error|密钥无效|鉴权失败/i.test(
      normalized,
    )
  ) {
    return {
      headline: 'API 密钥无效或已过期 (401)',
      hint: '请前往「模型服务」重新填写或检测该平台的 API 密钥，或切换至其他已配置服务商。',
    };
  }
  if (
    /\b404\b|model_not_found|无可用渠道|no available channel/i.test(normalized)
  ) {
    return {
      headline: '当前模型在此服务商下不可用',
      hint: '当前服务商暂未提供此模型渠道，可切换至其他可用模型或在「模型服务」中同步模型列表。',
    };
  }
  if (
    /\b429\b|rate_limit|rate limit|too many requests|频率受限/i.test(normalized)
  ) {
    return {
      headline: '请求频率受限 (429)',
      hint: '当前服务商触发限流，请稍后重试或一键切换至其他已配置服务商。',
    };
  }
  return {
    headline: '请求失败',
    hint: '请检查网络连接、API 地址与模型配置，或切换至其他已配置服务商重试。',
  };
}

function inferFailedProvider(
  selectedModelId: string | null,
  requestedModelId: string,
  flat: readonly ModelInfo[],
): ProviderId | null {
  if (selectedModelId) {
    const matched = flat.find((model) => model.id === selectedModelId);
    if (matched) return matched.provider;
  }
  const ref = selectedModelId || requestedModelId;
  if (!ref) return null;
  const parsedCustom = parseCustomModelId(ref);
  if (parsedCustom) return parsedCustom.providerId;
  if (isCustomProviderId(ref)) return ref;
  return getProviderOfModel(ref);
}

function pickAlternativeModel(
  flat: readonly ModelInfo[],
  failedProvider: ProviderId | null,
  selectedModelId: string | null,
): ModelInfo | null {
  if (flat.length === 0) return null;
  const candidates = failedProvider
    ? flat.filter((model) => model.provider !== failedProvider)
    : flat.filter((model) => model.id !== selectedModelId);
  if (candidates.length === 0) return null;

  const failedIsCustom = failedProvider
    ? isCustomProviderId(failedProvider)
    : false;
  if (failedIsCustom) {
    return (
      candidates.find((model) => !isCustomProviderId(model.provider)) ??
      candidates[0] ??
      null
    );
  }
  return (
    candidates.find((model) => isCustomProviderId(model.provider)) ??
    candidates[0] ??
    null
  );
}

function ChatErrorBanner({ error }: { error: string }) {
  const { send, regenerate, isStreaming } = useChat();
  const messages = useChatStore((s) => s.messages);
  const { flat, selectedModelId, requestedModelId, selectModel } =
    useModelSelection();

  const diagnosis = useMemo(() => classifyChatError(error), [error]);
  const alternativeModel = useMemo(() => {
    const failedProvider = inferFailedProvider(
      selectedModelId,
      requestedModelId,
      flat,
    );
    return pickAlternativeModel(flat, failedProvider, selectedModelId);
  }, [flat, requestedModelId, selectedModelId]);

  const lastMessage = messages[messages.length - 1] ?? null;
  const lastUserIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') return i;
    }
    return -1;
  }, [messages]);
  const lastUserMessage = lastUserIndex >= 0 ? messages[lastUserIndex] ?? null : null;
  const canRetry = Boolean(lastUserMessage || lastMessage?.role === 'assistant');

  const handleRetryLast = async () => {
    if (isStreaming || !canRetry) return;
    useChatStore.getState().setError(null);

    if (lastMessage?.role === 'assistant') {
      await regenerate(lastMessage.id);
      return;
    }

    if (!lastUserMessage) return;
    const rawText = lastUserMessage.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    const hasNonImageAttachments = Boolean(
      lastUserMessage.attachments?.some((att) => att.kind !== 'image'),
    );
    const cleanedText = hasNonImageAttachments
      ? rawText.replace(STRIP_ATTACHMENT_TAG_RE, '').trimStart()
      : rawText;
    const parentId =
      lastUserMessage.parentId !== undefined
        ? lastUserMessage.parentId
        : lastUserIndex > 0
          ? (messages[lastUserIndex - 1]?.id ?? null)
          : null;

    await send({
      text: cleanedText,
      attachments: lastUserMessage.attachments,
      parentId,
    });
  };

  return (
    <div
      role="alert"
      data-testid="chat-error-banner"
      className="claw-panel-enter space-y-2.5 rounded-xl border border-destructive/35 bg-destructive/6 p-3.5 text-sm shadow-2xs dark:border-destructive/45 dark:bg-destructive/10"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-semibold text-destructive">
            {diagnosis.headline}
          </div>
          <p className="text-xs leading-relaxed text-foreground/80">
            {diagnosis.hint}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="关闭错误提示"
          data-testid="chat-error-dismiss"
          className="size-6 shrink-0 text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
          onClick={() => useChatStore.getState().setError(null)}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>

      <p className="rounded-lg border border-destructive/20 bg-background/75 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed break-all text-muted-foreground">
        {error}
      </p>

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {canRetry && (
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={isStreaming}
            data-testid="chat-error-retry"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => void handleRetryLast()}
          >
            <RefreshCwIcon className="size-3" />
            <span>重试上一条消息</span>
          </Button>
        )}
        {alternativeModel && (
          <Button
            type="button"
            size="sm"
            variant={canRetry ? 'secondary' : 'default'}
            data-testid="chat-error-switch-model"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => {
              selectModel(alternativeModel.id);
              useChatStore.getState().setError(null);
            }}
          >
            <ArrowLeftRightIcon className="size-3" />
            <span className="max-w-[240px] truncate">
              切换至 {alternativeModel.label}
            </span>
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="chat-error-open-settings"
          className="h-7 gap-1.5 px-2.5 text-xs"
          onClick={() => useWorkstationStore.getState().openSettings('providers')}
        >
          <Settings2Icon className="size-3" />
          前往模型服务
        </Button>
      </div>
    </div>
  );
}

function SubagentsBanner({ runs }: { runs: readonly ActiveSubagentRun[] }) {
  return (
    <div
      data-testid="subagents-banner"
      className="claw-panel-enter space-y-2 rounded-xl border border-primary/25 bg-primary/5 p-3 dark:bg-primary/10"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold text-accent-foreground">
        <GitForkIcon className="size-3.5" />
        <span>子代理并行协作</span>
        <span className="tabular-nums ml-auto text-[11px] font-normal text-muted-foreground">
          {runs.filter((r) => r.status === 'running').length} 运行中 / 共 {runs.length}
        </span>
      </div>
      <div className="space-y-1.5">
        {runs.map((run) => (
          <div
            key={run.toolUseId}
            className="claw-panel-enter rounded-lg border bg-background/90 px-2.5 py-2 text-xs transition-colors duration-180"
          >
            <div className="flex items-center gap-2">
              {run.status === 'running' ? (
                <Spinner size="sm" className="size-3.5 shrink-0 text-primary" />
              ) : run.status === 'done' ? (
                <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <XCircleIcon className="size-3.5 shrink-0 text-destructive" />
              )}
              <span className="font-medium text-foreground">
                {run.role || 'Sub-Agent'}
              </span>
              <span className="truncate text-muted-foreground">{run.task}</span>
              <span className="tabular-nums ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {formatModelDisplayLabel(run.model)}
                {run.turns !== undefined ? ` · ${run.turns} 轮` : ''}
              </span>
            </div>
            {run.summary && (
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                {run.summary}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

interface WelcomeModeCard {
  id: string;
  icon: typeof FileCode2Icon;
  title: string;
  description: string;
  tag: string;
  onClick: () => void;
}

function EmptyState() {
  const { send, isStreaming } = useChat();
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeContext = useWorkspacesStore((s) => s.activeContext);
  const agents = useAgentsStore((s) => s.profiles);
  const activeProfileId = useAgentsStore((s) => s.activeProfileId);
  const selectedSkillNames = useSkillsStore((s) => s.selectedSkillNames);
  const selectedKbIds = useKnowledgeStore((s) => s.selectedKbIds);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);

  const activeWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const activeProfile =
    agents.find((a) => a.id === activeProfileId) ?? null;
  const hasMatchingContext =
    Boolean(activeWorkspace && activeContext) &&
    activeContext?.workspace.id === activeWorkspace?.id;
  const rulesFiles = hasMatchingContext ? (activeContext?.rulesFiles ?? []) : [];
  const gitBranch =
    hasMatchingContext && activeContext?.gitStatus.isRepo
      ? activeContext.gitStatus.branch
      : null;

  const modeCards: readonly WelcomeModeCard[] = [
    {
      id: 'code-review',
      icon: FileCode2Icon,
      title: '代码与架构深度分析',
      description: '梳理当前工作区模块边界、状态流与可维护性风险，输出可执行改进清单',
      tag: '工程审查',
      onClick: () => {
        if (isStreaming) return;
        void send({
          text: '读取当前工作区目录结构，梳理核心模块边界与潜在架构风险，并给出可落地的改进建议。',
        });
      },
    },
    {
      id: 'image-studio',
      icon: ImageIcon,
      title: 'AI 图像创作工坊',
      description: '文生图与图生图一站式创作，支持多模型切换、画幅预设与高清画廊管理',
      tag: '文生图 · 图生图',
      onClick: () => {
        useMediaStore.getState().setActiveTab('image');
        setActiveNavView('media');
      },
    },
    {
      id: 'video-studio',
      icon: FilmIcon,
      title: 'AI 视频导演台',
      description: '文生视频与首尾帧图生视频，内置运镜指令胶囊与实时异步渲染队列',
      tag: '文生视频 · 首尾帧 I2V',
      onClick: () => {
        useMediaStore.getState().setActiveTab('video');
        setActiveNavView('media');
      },
    },
    {
      id: 'multi-arena',
      icon: Columns3Icon,
      title: '多模型 Arena 同屏对比',
      description: '单次提问并排对比 2–4 个旗舰模型输出质量、推理耗时与预估成本',
      tag: '2–4 模型并排',
      onClick: () => {
        setActiveNavView('arena');
      },
    },
  ];

  return (
    <div className="flex min-h-0 flex-col items-center justify-center py-4 text-center sm:py-6">
      {/* Claw Provider Triad Emblem */}
      <div className="mb-3.5 flex size-12 items-center justify-center rounded-2xl border border-border bg-card shadow-xs dark:border-white/12 dark:bg-neutral-900">
        <img
          src="/brand/final/claw-ui-mark.svg"
          alt="Claw"
          className="size-7.5 select-none"
          draggable={false}
        />
      </div>

      <h2 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
        今天想打造什么？
      </h2>
      <p className="mt-1.5 max-w-lg text-balance text-sm text-muted-foreground">
        Claw Workstation · 多模型工程对话、可视化画布与 AI 视觉创作台
      </p>

      {/* 当前工作区与 Agent 静默胶囊 */}
      <div
        data-testid="empty-context-pills"
        className="mt-3.5 flex flex-wrap items-center justify-center gap-2 text-xs"
      >
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-3 py-1 text-foreground/90">
          <FolderGit2Icon className="size-3.5 shrink-0 text-primary" />
          <span className="font-medium">
            {activeWorkspace ? activeWorkspace.name : '未绑定工作区'}
          </span>
          {gitBranch && (
            <span className="inline-flex items-center gap-0.5 text-muted-foreground">
              <GitBranchIcon className="size-3 shrink-0" />
              {gitBranch}
            </span>
          )}
          {rulesFiles.length > 0 && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
              <ShieldCheckIcon className="size-2.5 shrink-0" />
              {rulesFiles[0]?.name}
            </span>
          )}
        </span>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-3 py-1 text-foreground/90">
          <BotIcon className="size-3.5 shrink-0 text-primary" />
          <span>{activeProfile ? activeProfile.name : '默认助手'}</span>
        </span>

        {selectedSkillNames.length > 0 && (
          <span className="tabular-nums inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-muted-foreground">
            <WrenchIcon className="size-3 shrink-0 text-primary" />
            {selectedSkillNames.length} Skills
          </span>
        )}

        {selectedKbIds.length > 0 && (
          <span className="tabular-nums inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-muted-foreground">
            <BookOpenIcon className="size-3 shrink-0 text-primary" />
            {selectedKbIds.length} 知识库
          </span>
        )}
      </div>

      {/* 2×2 核心工作模式卡片 */}
      <ul
        data-testid="welcome-mode-cards"
        className="mt-5 grid w-full max-w-2xl grid-cols-1 gap-2.5 text-left @[400px]:grid-cols-2"
      >
        {modeCards.map(({ id, icon: Icon, title, description, tag, onClick }, idx) => (
          <li
            key={id}
            className="claw-panel-enter min-w-0"
            style={{
              animationDelay: `${idx * 40}ms`,
              animationFillMode: 'both',
            }}
          >
            <button
              type="button"
              data-testid={`welcome-card-${id}`}
              disabled={id === 'code-review' && isStreaming}
              onClick={onClick}
              className={cn(
                'claw-press group flex h-full w-full min-w-0 flex-col justify-between gap-2.5 rounded-2xl border border-border bg-card p-3.5 text-left shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                'hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-60',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex size-8.5 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-subtle text-primary transition-colors group-hover:border-primary/30 group-hover:bg-primary/10">
                  <Icon className="size-4" strokeWidth={1.9} />
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[10px] font-medium whitespace-nowrap text-foreground/80 transition-colors group-hover:border-primary/25 group-hover:bg-primary/12 group-hover:text-accent-foreground dark:group-hover:bg-primary/18 dark:group-hover:text-accent-foreground">
                  {tag}
                  <ArrowUpRightIcon className="size-3 shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" />
                </span>
              </div>

              <div className="min-w-0">
                <div className="truncate text-sm font-semibold tracking-tight text-card-foreground">
                  {title}
                </div>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {description}
                </p>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
