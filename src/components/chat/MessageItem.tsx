import { memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  BrainCircuitIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Code2Icon,
  CopyIcon,
  FileCodeIcon,
  FileDiffIcon,
  FileSearchIcon,
  FileTextIcon,
  GitForkIcon,
  GlobeIcon,
  ImageIcon,
  LayersIcon,
  Loader2Icon,
  OrbitIcon,
  PaperclipIcon,
  PencilIcon,
  PlugIcon,
  RefreshCwIcon,
  Share2Icon,
  TableIcon,
  TerminalIcon,
  Volume2Icon,
  VolumeXIcon,
  WrenchIcon,
  XCircleIcon,
} from 'lucide-react';

import { useChat } from '@/hooks/useChat';
import { formatCompactTokens } from '@/lib/compaction';
import { useI18n } from '@/lib/i18n';
import { formatModelDisplayLabel } from '@/lib/model-routing';
import { calculateMessageUsageCostUsd, formatUsd } from '@/lib/pricing';
import { splitInlineThinkTags } from '@/lib/think-tag-parser';
import { cn } from '@/lib/utils';
import { getTtsState, subscribeTtsState } from '@/lib/voice-state';
import { useArtifactsStore } from '@/stores/artifacts';
import { getSiblingInfo, useChatStore } from '@/stores/chat';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';
import type { ArtifactItem, ArtifactKind } from '@/types/workstation';

import { Markdown } from './Markdown';
import { ThinkingBlock } from './ThinkingBlock';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

interface Props {
  message: ChatMessage;
}

interface ParsedUserContextTag {
  type: string;
  label: string;
}

const CONTEXT_TAG_REGEX =
  /<context\s+type="([^"]+)"\s+label="([^"]+)"[^>]*?(?:\/>|>[\s\S]*?<\/context>)\s*/g;
const ATTACHMENT_TAG_REGEX =
  /<attachment\s+name="([^"]+)"[^>]*>[\s\S]*?<\/attachment>\s*/g;
const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';

function extractDisplayUserContent(raw: string): {
  contextTags: ParsedUserContextTag[];
  displayText: string;
} {
  if (!raw.startsWith('<context ') && !raw.startsWith('<attachment ')) {
    return { contextTags: [], displayText: raw };
  }

  const contextTags: ParsedUserContextTag[] = [];
  let remaining = raw;

  CONTEXT_TAG_REGEX.lastIndex = 0;
  remaining = remaining.replace(CONTEXT_TAG_REGEX, (_match, type: string, label: string) => {
    contextTags.push({ type, label });
    return '';
  });

  ATTACHMENT_TAG_REGEX.lastIndex = 0;
  remaining = remaining.replace(ATTACHMENT_TAG_REGEX, '');

  return {
    contextTags,
    displayText: remaining.trimStart(),
  };
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getArtifactIcon(kind: ArtifactKind) {
  switch (kind) {
    case 'html':
    case 'react':
      return FileCodeIcon;
    case 'svg':
      return ImageIcon;
    case 'mermaid':
      return GitForkIcon;
    case 'csv':
      return TableIcon;
    case 'markdown':
      return FileTextIcon;
    default:
      return Code2Icon;
  }
}

/**
 * 单条消息渲染组件 (Claw 2.0 统一静谧画布编辑流)
 *
 * - 用户消息：右对齐柔和胶囊气泡，去除多余头像/昵称噪点。
 * - 助手消息：直接铺陈在统一 `bg-background` 画布上，兼容原生 thinking block 与正文内联 `<think>`，
 *   窄屏 `<520px` 自动取消左缩进释放正文/表格/代码阅读宽度。
 */
export const MessageItem = memo(function MessageItem({ message }: Props) {
  const isUser = message.role === 'user';
  const { editAndFork, regenerate, switchBranch, isStreaming } = useChat();
  const { t } = useI18n();

  const allMessages = useChatStore((s) => s.allMessages);
  const conversationId = useChatStore((s) => s.conversationId);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const artifactsByConversation = useArtifactsStore((s) => s.byConversation);
  const setActiveArtifact = useArtifactsStore((s) => s.setActiveArtifact);
  const openRightCanvas = useWorkstationStore((s) => s.openRightCanvas);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);

  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [lightboxImage, setLightboxImage] = useState<{
    src: string;
    name?: string;
  } | null>(null);

  const ttsState = useSyncExternalStore(
    subscribeTtsState,
    getTtsState,
    getTtsState,
  );
  const isSpeakingThis =
    !isUser &&
    ttsState.messageId === message.id &&
    (ttsState.status === 'speaking' || ttsState.status === 'loading');
  const isTtsLoadingThis =
    !isUser &&
    ttsState.messageId === message.id &&
    ttsState.status === 'loading';
  const ttsFeedbackThis =
    !isUser && ttsState.messageId === message.id
      ? ttsState.error || ttsState.notice
      : null;

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);

  const {
    textBlocks,
    thinkingBlocks,
    toolUseBlocks,
    toolResultBlocks,
    imageBlocks,
  } = useMemo(() => {
    const content = message.content;
    return {
      textBlocks: content.filter(
        (b): b is Extract<(typeof content)[number], { type: 'text' }> =>
          b.type === 'text',
      ),
      thinkingBlocks: content.filter(
        (b): b is Extract<(typeof content)[number], { type: 'thinking' }> =>
          b.type === 'thinking',
      ),
      toolUseBlocks: content.filter(
        (b): b is Extract<(typeof content)[number], { type: 'tool_use' }> =>
          b.type === 'tool_use',
      ),
      toolResultBlocks: content.filter(
        (b): b is Extract<(typeof content)[number], { type: 'tool_result' }> =>
          b.type === 'tool_result',
      ),
      imageBlocks: content.filter(
        (b): b is Extract<(typeof content)[number], { type: 'image' }> =>
          b.type === 'image',
      ),
    };
  }, [message]);

  const rawFullText = textBlocks.map((b) => b.text).join('');
  const nativeThinking = thinkingBlocks.map((b) => b.thinking).join('');

  const { contextTags, displayText, fullThinking } = useMemo(() => {
    if (isUser) {
      const parsed = extractDisplayUserContent(rawFullText);
      return {
        contextTags: parsed.contextTags,
        displayText: parsed.displayText,
        fullThinking: '',
      };
    }

    // 兜底拆分内联 <think>...</think> 标签（兼容 Ollama / 中转站将思考混入正文的情况）
    const inlineSplit = splitInlineThinkTags(rawFullText);
    const mergedThinking = [nativeThinking.trim(), inlineSplit.thinking.trim()]
      .filter(Boolean)
      .join('\n\n');

    return {
      contextTags: [] as ParsedUserContextTag[],
      displayText: inlineSplit.text,
      fullThinking: mergedThinking,
    };
  }, [isUser, nativeThinking, rawFullText]);

  const hasAnswer = Boolean(displayText.trim()) || toolUseBlocks.length > 0;
  const thinkingOnly =
    !isUser &&
    !message.streaming &&
    Boolean(fullThinking) &&
    !hasAnswer;

  const nonImageAttachments = useMemo(
    () => (message.attachments ?? []).filter((a) => a.kind !== 'image'),
    [message.attachments],
  );

  const siblingInfo = useMemo(() => {
    if (allMessages.length <= 1) {
      return { siblings: [message], index: 0, total: 1 };
    }
    return getSiblingInfo(allMessages, message.id);
  }, [allMessages, message]);

  const messageArtifacts = useMemo<ArtifactItem[]>(() => {
    if (isUser || !conversationId) return [];
    const list = artifactsByConversation[conversationId] ?? [];
    return list.filter((a) => a.messageId === message.id);
  }, [artifactsByConversation, conversationId, isUser, message.id]);

  const usageCostUsd = useMemo(() => {
    if (!message.usage) return null;
    return calculateMessageUsageCostUsd(message.model ?? '', message.usage);
  }, [message.model, message.usage]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayText || rawFullText);
      setCopied(true);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleStartEdit = () => {
    setDraft(displayText);
    setEditing(true);
  };

  const handleSaveFork = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    setEditing(false);
    await editAndFork(message.id, trimmed);
  };

  const handleOpenArtifact = (artifact: ArtifactItem) => {
    setActiveArtifact(artifact.id);
    openRightCanvas('artifacts');
  };

  const handleToggleTts = () => {
    if (isSpeakingThis) {
      void import('@/lib/voice').then(({ stopSpeaking }) => stopSpeaking());
      return;
    }
    const contentToSpeak = displayText || rawFullText;
    if (!contentToSpeak.trim()) return;
    void import('@/lib/voice').then(({ speakMessageText }) =>
      speakMessageText(message.id, contentToSpeak),
    );
  };

  const handleOpenShareImage = () => {
    window.dispatchEvent(
      new CustomEvent('claw:open-export-dialog', {
        detail: { messageId: message.id, defaultFormat: 'image' },
      }),
    );
  };

  const handleUpgradeToMission = async () => {
    const goal = (displayText || rawFullText).trim();
    if (!goal) return;
    setActiveNavView('missions');
    try {
      const { useMissionsStore } = await import('@/stores/missions');
      await useMissionsStore.getState().createMissionFromGoal({
        goal,
        workspaceId: activeWorkspaceId,
      });
    } catch (err) {
      console.warn('upgrade message to mission failed', err);
    }
  };

  const imageLightbox = (
    <Dialog
      open={Boolean(lightboxImage)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setLightboxImage(null);
      }}
    >
      <DialogContent
        aria-label="图片放大预览"
        className="max-h-[92vh] w-auto max-w-[92vw] gap-2 border-white/15 bg-zinc-950/95 p-3 text-white shadow-2xl sm:max-w-[92vw]"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{lightboxImage?.name ?? '图片放大预览'}</DialogTitle>
          <DialogDescription>按 Esc 或点击关闭按钮退出图片预览。</DialogDescription>
        </DialogHeader>
        {lightboxImage && (
          <div className="flex flex-col items-center gap-2">
            <img
              src={lightboxImage.src}
              alt={lightboxImage.name ?? '预览'}
              className="claw-media-swap max-h-[80vh] max-w-[86vw] rounded-lg object-contain"
            />
            {lightboxImage.name && (
              <p className="max-w-[80vw] truncate text-xs text-zinc-300">
                {lightboxImage.name}
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );

  if (isUser) {
    return (
      <div
        data-role="user"
        className="group/message flex w-full min-w-0 flex-col items-end gap-1.5"
      >
        <div className="min-w-0 max-w-[78%] space-y-2 rounded-2xl rounded-br-sm border border-border/60 bg-muted px-4 py-2.5 text-left text-sm text-foreground transition-colors duration-180 dark:border-white/8 dark:bg-surface-elevated">
          {contextTags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {contextTags.map((tag, idx) => (
                <span
                  key={`${tag.type}-${tag.label}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30"
                >
                  <span>@{tag.label}</span>
                </span>
              ))}
            </div>
          )}

          {imageBlocks.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {imageBlocks.map((img, idx) => (
                <button
                  key={`${img.name ?? 'img'}-${idx}`}
                  type="button"
                  onClick={() =>
                    setLightboxImage({ src: img.data_url, name: img.name })
                  }
                  className="group/img relative cursor-pointer overflow-hidden rounded-lg border bg-background transition-opacity hover:opacity-95"
                  title={img.name ? `预览图片：${img.name}` : '点击放大预览'}
                >
                  <img
                    src={img.data_url}
                    alt={img.name ?? '用户上传图片'}
                    className="max-h-44 max-w-60 object-cover"
                  />
                  {img.name && (
                    <span className="absolute right-1 bottom-1 max-w-[90%] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white">
                      {img.name}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {nonImageAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {nonImageAttachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-md border bg-background/80 px-2 py-1 text-[11px] text-foreground"
                >
                  <PaperclipIcon className="size-3 text-primary" />
                  <span className="max-w-44 truncate font-medium">{att.name}</span>
                  <span className="tabular-nums text-[10px] text-muted-foreground">
                    {formatBytes(att.sizeBytes)}
                  </span>
                </span>
              ))}
            </div>
          )}

          {editing ? (
            <div className="claw-panel-enter min-w-[260px] space-y-2 sm:min-w-[360px]">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                autoFocus
                aria-label="编辑消息并分叉"
                className="min-h-20 bg-background text-sm"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setEditing(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-3 text-xs"
                  disabled={!draft.trim() || isStreaming}
                  onClick={() => void handleSaveFork()}
                >
                  保存并创建分支
                </Button>
              </div>
            </div>
          ) : displayText ? (
            <Markdown>{displayText}</Markdown>
          ) : imageBlocks.length === 0 ? (
            <div className="text-sm text-muted-foreground">(空消息)</div>
          ) : null}
        </div>

        {!editing && (
          <div className="flex items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
            {siblingInfo.total > 1 && (
              <div
                data-testid={`branch-switcher-${message.id}`}
                className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background px-1 py-0.5"
              >
                <button
                  type="button"
                  aria-label="上一个分支"
                  disabled={siblingInfo.index <= 0}
                  onClick={() => {
                    const target = siblingInfo.siblings[siblingInfo.index - 1];
                    if (target) switchBranch(target.id);
                  }}
                  className="rounded p-0.5 hover:bg-muted disabled:opacity-35"
                >
                  <ChevronLeftIcon className="size-3" />
                </button>
                <span className="tabular-nums px-1 text-[10px] font-medium text-foreground">
                  {siblingInfo.index + 1} / {siblingInfo.total}
                </span>
                <button
                  type="button"
                  aria-label="下一个分支"
                  disabled={siblingInfo.index >= siblingInfo.total - 1}
                  onClick={() => {
                    const target = siblingInfo.siblings[siblingInfo.index + 1];
                    if (target) switchBranch(target.id);
                  }}
                  className="rounded p-0.5 hover:bg-muted disabled:opacity-35"
                >
                  <ChevronRightIcon className="size-3" />
                </button>
              </div>
            )}

            <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100">
              <button
                type="button"
                aria-label="复制 Markdown"
                title="复制 Markdown"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                {copied ? (
                  <CheckIcon className="size-3 text-emerald-600" />
                ) : (
                  <CopyIcon className="size-3" />
                )}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>

              <button
                type="button"
                aria-label="编辑并分叉"
                title="编辑并创建新分支"
                disabled={isStreaming}
                onClick={handleStartEdit}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:opacity-40"
              >
                <PencilIcon className="size-3" />
                <span>编辑</span>
              </button>

              <button
                type="button"
                data-testid="message-upgrade-mission-button"
                aria-label={t('chat.upgradeToMission')}
                title={t('chat.upgradeToMissionTooltip')}
                disabled={!displayText.trim() && !rawFullText.trim()}
                onClick={() => void handleUpgradeToMission()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-primary disabled:opacity-40"
              >
                <OrbitIcon className="size-3" />
                <span>{t('chat.upgradeToMission')}</span>
              </button>
            </div>
          </div>
        )}

        {imageLightbox}
      </div>
    );
  }

  return (
    <div
      data-role="assistant"
      className="group/message flex w-full min-w-0 flex-col gap-2 bg-background"
    >
      {/* 静谧助手头部：精巧图标 + 模型名 */}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex size-5.5 shrink-0 items-center justify-center rounded-md border border-border bg-background dark:border-white/12 dark:bg-neutral-900">
          <img
            src={BRAND_ICON_SRC}
            alt="Claw"
            className="size-3.5 select-none"
            draggable={false}
          />
        </span>
        <span
          className="font-medium text-foreground/85"
          title={message.model ?? undefined}
        >
          {formatModelDisplayLabel(message.model)}
        </span>
        {message.streaming && (
          <span className="inline-flex items-center gap-1 text-[11px] text-accent-foreground">
            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
            生成中
          </span>
        )}
      </div>

      {/* 全宽编辑流内容区（<520px 窄屏去掉 pl-7.5 左缩进释放阅读宽度） */}
      <div className="min-w-0 space-y-3 pl-0 @[520px]:pl-7.5">
        {imageBlocks.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {imageBlocks.map((img, idx) => (
              <button
                key={`${img.name ?? 'img'}-${idx}`}
                type="button"
                onClick={() =>
                  setLightboxImage({ src: img.data_url, name: img.name })
                }
                className="group/img relative cursor-pointer overflow-hidden rounded-lg border bg-surface-subtle transition-opacity hover:opacity-95"
                title={img.name ? `预览图片：${img.name}` : '点击放大预览'}
              >
                <img
                  src={img.data_url}
                  alt={img.name ?? '生成图片'}
                  className="max-h-56 max-w-80 object-cover"
                />
              </button>
            ))}
          </div>
        )}

        {fullThinking && (
          <ThinkingBlock
            text={fullThinking}
            streaming={message.streaming}
            hasAnswer={hasAnswer}
            defaultOpen={thinkingOnly}
          />
        )}

        {thinkingOnly && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            模型只返回思考过程，未返回正文。
          </div>
        )}

        {displayText ? (
          <Markdown>{displayText}</Markdown>
        ) : !message.streaming &&
          !fullThinking &&
          toolUseBlocks.length === 0 &&
          imageBlocks.length === 0 ? (
          <div className="text-sm text-muted-foreground">(空消息)</div>
        ) : null}

        {toolUseBlocks.length > 0 && (
          <div className="space-y-2">
            {toolUseBlocks.map((b) => {
              const result = toolResultBlocks.find(
                (r) => r.tool_use_id === b.id,
              );
              return (
                <ToolUseCard
                  key={b.id}
                  name={b.name}
                  input={b.input}
                  result={result}
                  onOpenCanvas={openRightCanvas}
                />
              );
            })}
          </div>
        )}

        {messageArtifacts.length > 0 && (
          <div className="grid grid-cols-1 gap-2 pt-0.5 sm:grid-cols-2">
            {messageArtifacts.map((artifact) => {
              const ArtifactIcon = getArtifactIcon(artifact.kind);
              return (
                <button
                  key={artifact.id}
                  type="button"
                  data-testid={`artifact-chip-${artifact.id}`}
                  onClick={() => handleOpenArtifact(artifact)}
                  className="claw-press group/art flex w-full min-w-0 items-center gap-2.5 rounded-xl border border-border/90 bg-card px-3 py-2 text-left shadow-2xs transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/45 hover:bg-accent/40 hover:shadow-xs"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <ArtifactIcon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
                      <span className="min-w-0 truncate">{artifact.title}</span>
                      <span className="tabular-nums shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px] font-normal text-muted-foreground">
                        v{artifact.version}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {artifact.kind.toUpperCase()} · 在右侧画布预览
                    </span>
                  </span>
                  <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/art:translate-x-0.5 group-hover/art:-translate-y-0.5 group-hover/art:text-primary" />
                </button>
              );
            })}
          </div>
        )}

        {/* 静默底栏：分支切换 + 操作栏 + 右对齐等宽 Token/成本 */}
        {!message.streaming && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground">
            {siblingInfo.total > 1 && (
              <div
                data-testid={`branch-switcher-${message.id}`}
                className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background px-1 py-0.5"
              >
                <button
                  type="button"
                  aria-label="上一个分支"
                  disabled={siblingInfo.index <= 0}
                  onClick={() => {
                    const target = siblingInfo.siblings[siblingInfo.index - 1];
                    if (target) switchBranch(target.id);
                  }}
                  className="rounded p-0.5 hover:bg-muted disabled:opacity-35"
                >
                  <ChevronLeftIcon className="size-3" />
                </button>
                <span className="tabular-nums px-1 text-[10px] font-medium text-foreground">
                  {siblingInfo.index + 1} / {siblingInfo.total}
                </span>
                <button
                  type="button"
                  aria-label="下一个分支"
                  disabled={siblingInfo.index >= siblingInfo.total - 1}
                  onClick={() => {
                    const target = siblingInfo.siblings[siblingInfo.index + 1];
                    if (target) switchBranch(target.id);
                  }}
                  className="rounded p-0.5 hover:bg-muted disabled:opacity-35"
                >
                  <ChevronRightIcon className="size-3" />
                </button>
              </div>
            )}

            <div
              className={cn(
                'flex items-center gap-0.5 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100',
                isSpeakingThis ? 'opacity-100' : 'opacity-60',
              )}
            >
              <button
                type="button"
                aria-label="复制 Markdown"
                title="复制 Markdown"
                onClick={() => void handleCopy()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                {copied ? (
                  <CheckIcon className="size-3 text-emerald-600" />
                ) : (
                  <CopyIcon className="size-3" />
                )}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>

              <button
                type="button"
                aria-label="重新生成"
                title="重新生成兄弟分支回答"
                disabled={isStreaming}
                onClick={() => void regenerate(message.id)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:opacity-40"
              >
                <RefreshCwIcon className="size-3" />
                <span>重试</span>
              </button>

              <button
                type="button"
                data-testid="message-tts-button"
                aria-label={isSpeakingThis ? '停止朗读' : '朗读消息'}
                title={isSpeakingThis ? '停止朗读' : '朗读消息'}
                disabled={!displayText.trim() && !rawFullText.trim()}
                onClick={handleToggleTts}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:opacity-40',
                  isSpeakingThis &&
                    'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
                )}
              >
                {isTtsLoadingThis ? (
                  <Loader2Icon className="size-3 animate-spin" />
                ) : isSpeakingThis ? (
                  <VolumeXIcon className="size-3" />
                ) : (
                  <Volume2Icon className="size-3" />
                )}
                <span>
                  {isTtsLoadingThis ? '合成中' : isSpeakingThis ? '停止' : '朗读'}
                </span>
              </button>

              <button
                type="button"
                data-testid="message-share-image-button"
                aria-label="生成分享图"
                title="生成分享长图"
                onClick={handleOpenShareImage}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
              >
                <Share2Icon className="size-3" />
                <span>分享图</span>
              </button>

              <button
                type="button"
                data-testid="message-upgrade-mission-button"
                aria-label={t('chat.upgradeToMission')}
                title={t('chat.upgradeToMissionTooltip')}
                disabled={!displayText.trim() && !rawFullText.trim()}
                onClick={() => void handleUpgradeToMission()}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-muted hover:text-primary disabled:opacity-40"
              >
                <OrbitIcon className="size-3" />
                <span>{t('chat.upgradeToMission')}</span>
              </button>
            </div>

            {ttsFeedbackThis && (
              <span
                data-testid="message-tts-feedback"
                title={ttsFeedbackThis}
                className="max-w-64 truncate rounded bg-muted px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
              >
                {ttsFeedbackThis}
              </span>
            )}

            {message.usage && (
              <span
                data-testid={`usage-pill-${message.id}`}
                className="tabular-nums ml-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground/80"
              >
                <span>
                  {formatCompactTokens(message.usage.input_tokens)}↑ ·{' '}
                  {formatCompactTokens(message.usage.output_tokens)}↓
                </span>
                {message.usage.cache_read_input_tokens ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    缓存 {formatCompactTokens(message.usage.cache_read_input_tokens)}
                  </span>
                ) : null}
                {usageCostUsd !== null && usageCostUsd > 0 && (
                  <span className="font-medium text-foreground/75">
                    {formatUsd(usageCostUsd)}
                  </span>
                )}
              </span>
            )}
          </div>
        )}
      </div>

      {imageLightbox}
    </div>
  );
});

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function summarizeDiffLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
}

function InlineCopyMicroButton({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <button
      type="button"
      aria-label={copied ? `已${label}` : label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          // ignore
        }
      }}
      className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      {copied ? (
        <>
          <CheckIcon className="size-3 text-emerald-500" />
          <span>已复制</span>
        </>
      ) : (
        <>
          <CopyIcon className="size-3" />
          <span>复制</span>
        </>
      )}
    </button>
  );
}

function ToolUseCard({
  name,
  input,
  result,
  onOpenCanvas,
}: {
  name: string;
  input: unknown;
  result?: Extract<ChatMessage['content'][number], { type: 'tool_result' }>;
  onOpenCanvas: (tab: 'artifacts' | 'files' | 'diff' | 'terminal') => void;
}) {
  const [open, setOpen] = useState(false);
  const toolIdentity = useMemo(() => describeToolIdentity(name), [name]);
  const inputRecord = useMemo(() => {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      return input as Record<string, unknown>;
    }
    return {};
  }, [input]);
  const parsedResult = useMemo(
    () => (result ? parseJsonSafe(result.content) : null),
    [result],
  );
  const serializedInput = useMemo(() => JSON.stringify(input, null, 2), [input]);

  const isShell = name === 'run_shell';
  const isEdit = name === 'edit_file' || name === 'write_file';
  const isSearch = name === 'web_search' || name === 'kb_search';
  const isArtifactTool = name === 'create_artifact';

  const summaryHint = useMemo(() => {
    if (isShell && typeof inputRecord.command === 'string') {
      return `$ ${inputRecord.command}`;
    }
    if (isEdit && typeof inputRecord.path === 'string') {
      return inputRecord.path;
    }
    if (isSearch && typeof inputRecord.query === 'string') {
      return inputRecord.query;
    }
    if (typeof inputRecord.path === 'string') return inputRecord.path;
    if (typeof inputRecord.pattern === 'string') return inputRecord.pattern;
    if (typeof inputRecord.url === 'string') return inputRecord.url;
    if (typeof inputRecord.title === 'string') return inputRecord.title;
    return null;
  }, [inputRecord, isEdit, isSearch, isShell]);

  const diffStats = useMemo(() => {
    if (name !== 'edit_file' || typeof parsedResult?.diff !== 'string') {
      return null;
    }
    return summarizeDiffLines(parsedResult.diff);
  }, [name, parsedResult]);

  const searchHitCount = useMemo(() => {
    if (!isSearch || !parsedResult) return null;
    const hits = parsedResult.hits;
    return Array.isArray(hits) ? hits.length : null;
  }, [isSearch, parsedResult]);

  const shellExitCode =
    isShell && typeof parsedResult?.exitCode === 'number'
      ? parsedResult.exitCode
      : null;

  const shellCopyText = useMemo(() => {
    if (!isShell || !parsedResult) return '';
    const parts: string[] = [];
    if (typeof inputRecord.command === 'string' && inputRecord.command) {
      parts.push(`$ ${inputRecord.command}`);
    }
    if (typeof parsedResult.stdout === 'string' && parsedResult.stdout) {
      parts.push(parsedResult.stdout);
    }
    if (typeof parsedResult.stderr === 'string' && parsedResult.stderr) {
      parts.push(parsedResult.stderr);
    }
    return parts.join('\n');
  }, [inputRecord.command, isShell, parsedResult]);

  const ToolIcon = getToolIcon(name, Boolean(toolIdentity.ownerLabel));

  return (
    <div
      className={cn(
        'min-w-0 max-w-full overflow-hidden rounded-xl border text-xs transition-colors',
        result?.is_error
          ? 'border-destructive/45 bg-destructive/5'
          : 'border-border/80 bg-surface-subtle/70',
      )}
    >
      <div className="flex items-center gap-1 pr-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 py-2 text-left transition-colors duration-150 hover:bg-muted/50"
        >
          <ChevronRightIcon
            className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
              open && 'rotate-90',
            )}
          />
          <ToolIcon className="size-3.5 shrink-0 text-primary" />
          <span className="shrink-0 font-mono font-medium">
            {toolIdentity.displayName}
          </span>
          {toolIdentity.ownerLabel && (
            <Badge variant="outline" className="shrink-0 px-1 py-0 text-[10px] font-normal">
              {toolIdentity.ownerLabel}
            </Badge>
          )}
          {summaryHint && (
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground">
              {summaryHint}
            </span>
          )}
          {diffStats && (
            <span className="tabular-nums shrink-0 font-mono text-[10px]">
              <span className="text-emerald-600 dark:text-emerald-400">
                +{diffStats.added}
              </span>{' '}
              <span className="text-rose-600 dark:text-rose-400">
                -{diffStats.removed}
              </span>
            </span>
          )}
          {searchHitCount !== null && (
            <span className="tabular-nums shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30">
              {searchHitCount} 条命中
            </span>
          )}
          {shellExitCode !== null && (
            <span
              className={cn(
                'tabular-nums shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]',
                shellExitCode === 0
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                  : 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
              )}
            >
              exit {shellExitCode}
            </span>
          )}
          {result && !result.is_error && (
            <CheckCircle2Icon className="ml-auto size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          {result?.is_error && (
            <XCircleIcon className="ml-auto size-3.5 shrink-0 text-destructive" />
          )}
          {!result && (
            <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
              <Spinner size="sm" className="size-3" />
              执行中…
            </span>
          )}
        </button>

        {isShell && (
          <button
            type="button"
            onClick={() => onOpenCanvas('terminal')}
            className="claw-press shrink-0 rounded px-1.5 py-1 text-[10px] font-medium text-accent-foreground transition-colors duration-150 hover:bg-primary/12"
          >
            终端画布
          </button>
        )}
        {name === 'edit_file' && result && !result.is_error && (
          <button
            type="button"
            onClick={() => onOpenCanvas('diff')}
            className="claw-press shrink-0 rounded px-1.5 py-1 text-[10px] font-medium text-accent-foreground transition-colors duration-150 hover:bg-primary/12"
          >
            Diff
          </button>
        )}
        {isArtifactTool && result && !result.is_error && (
          <button
            type="button"
            onClick={() => onOpenCanvas('artifacts')}
            className="claw-press shrink-0 rounded px-1.5 py-1 text-[10px] font-medium text-accent-foreground transition-colors duration-150 hover:bg-primary/12"
          >
            预览
          </button>
        )}
      </div>

      <div
        className="claw-accordion"
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open || undefined}
      >
        <div className="claw-accordion-inner">
          <div className="border-t bg-background/70 px-3 py-2 text-xs">
            {isShell && parsedResult ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>终端输出</span>
                  {shellCopyText && (
                    <InlineCopyMicroButton text={shellCopyText} label="复制终端输出" />
                  )}
                </div>
                <div className="max-w-full overflow-hidden rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100">
                  <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-emerald-400">
                    $ {String(inputRecord.command ?? '')}
                  </div>
                  {typeof parsedResult.stdout === 'string' && parsedResult.stdout && (
                    <pre className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-zinc-200">
                      {truncateForDisplay(parsedResult.stdout, 3000)}
                    </pre>
                  )}
                  {typeof parsedResult.stderr === 'string' && parsedResult.stderr && (
                    <pre className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-rose-400">
                      {truncateForDisplay(parsedResult.stderr, 2000)}
                    </pre>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="mb-1 flex items-center justify-between text-muted-foreground">
                  <span>参数：</span>
                  <InlineCopyMicroButton text={serializedInput} label="复制工具参数" />
                </div>
                <pre className="max-w-full overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded bg-muted/40 p-2 font-mono text-[11px]">
                  <code className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                    {serializedInput}
                  </code>
                </pre>
                {result && (
                  <>
                    <div className="mt-2 mb-1 flex items-center justify-between text-muted-foreground">
                      <span>{result.is_error ? '错误：' : '结果：'}</span>
                      <InlineCopyMicroButton text={result.content} label="复制工具输出" />
                    </div>
                    <pre
                      className={cn(
                        'max-h-72 max-w-full overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded p-2 font-mono text-[11px]',
                        result.is_error ? 'bg-destructive/10' : 'bg-muted/40',
                      )}
                    >
                      <code className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                        {truncateForDisplay(result.content, 4000)}
                      </code>
                    </pre>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function getToolIcon(name: string, isMcp: boolean) {
  if (isMcp) return PlugIcon;
  switch (name) {
    case 'run_shell':
      return TerminalIcon;
    case 'edit_file':
    case 'write_file':
      return FileDiffIcon;
    case 'web_search':
    case 'web_fetch':
      return GlobeIcon;
    case 'kb_search':
      return BookOpenIcon;
    case 'read_file':
    case 'list_dir':
    case 'grep_search':
    case 'find_files':
      return FileSearchIcon;
    case 'create_artifact':
      return LayersIcon;
    case 'memory_save':
      return BrainCircuitIcon;
    case 'spawn_subagent':
      return GitForkIcon;
    default:
      return WrenchIcon;
  }
}

function describeToolIdentity(name: string): {
  displayName: string;
  ownerLabel: string | null;
} {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!match) {
    return { displayName: name, ownerLabel: null };
  }
  return {
    displayName: match[2] || name,
    ownerLabel: `MCP: ${match[1]}`,
  };
}

function truncateForDisplay(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n\n…(截断 ${s.length - max} 字符)`;
}
