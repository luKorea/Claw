import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { OrbitIcon } from 'lucide-react';

import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { usePrompts } from '@/hooks/usePrompts';
import { useTimeoutMessage } from '@/hooks/useTimeoutMessage';
import { useI18n } from '@/lib/i18n';
import { resolveModelSupportsThinking } from '@/lib/model-routing';
import { cn, uuid } from '@/lib/utils';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type {
  ApprovalMode,
  Attachment,
  ContextMention,
} from '@/types/workstation';

import { Textarea } from '@/components/ui/textarea';

import { AttachmentPreviewDialog } from './composer/AttachmentPreviewDialog';
import { AttachmentStrip } from './composer/AttachmentStrip';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { MentionSlashPopover } from './composer/MentionSlashPopover';

const SmartPasteBars = lazy(() =>
  import('./composer/SmartPasteBars').then((m) => ({
    default: m.SmartPasteBars,
  })),
);
import {
  APPROVAL_LABELS,
  MAX_ROWS,
  type MessageInputProps,
  type PendingPreset,
  type SlashOption,
} from './composer/types';
import { useAttachmentsAndPaste } from './composer/useAttachmentsAndPaste';
import { useComposerActions } from './composer/useComposerActions';
import { useComposerPopovers } from './composer/useComposerPopovers';
import { useVoiceInput } from './composer/useVoiceInput';

export type { MessageInputProps } from './composer/types';

/**
 * 旗舰 2-Tier 命令输入台（Claude Desktop × Cherry Studio 融合形态）
 *
 * - 流式期间不禁用输入区，允许用户提前撰写下一条追问，仅禁用发送键并展示停止键；
 * - 提交后立即重置输入框高度，发送首步失败时自动回滚草稿与附件；
 * - 欢迎页（无会话）同样可选择提示词预设并在首条发送时生效；
 * - Tauri 桌面端通过 `read_image_as_data_url` 与文档同批读取，杜绝二次弹窗。
 */
export function MessageInput({ onSend, className }: MessageInputProps) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mentions, setMentions] = useState<ContextMention[]>([]);
  const [pendingPreset, setPendingPreset] = useState<PendingPreset | null>(
    null,
  );
  const [urlInputOpen, setUrlInputOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);

  const [toast, showToast] = useTimeoutMessage(2600);
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { send, cancel, compactConversation, isStreaming, error } = useChat();
  const { current, createNew, update: updateConv } = useConversations();
  const { list: prompts, refresh: refreshPrompts } = usePrompts();

  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const defaultThinkingEnabled = useSettingsStore(
    (s) => s.defaultThinkingEnabled,
  );
  const defaultThinkingBudget = useSettingsStore(
    (s) => s.defaultThinkingBudget,
  );
  const defaultApprovalMode = useSettingsStore((s) => s.defaultApprovalMode);
  const setDefaultThinkingEnabled = useSettingsStore(
    (s) => s.setDefaultThinkingEnabled,
  );
  const setDefaultThinkingBudget = useSettingsStore(
    (s) => s.setDefaultThinkingBudget,
  );
  const sendShortcut = useSettingsStore((s) => s.sendShortcut);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const fileTree = useWorkspacesStore((s) => s.fileTree);
  const knowledgeBases = useKnowledgeStore((s) => s.knowledgeBases);
  const toggleSelectedKb = useKnowledgeStore((s) => s.toggleSelectedKb);
  const selectedKbIds = useKnowledgeStore((s) => s.selectedKbIds);
  const skills = useSkillsStore((s) => s.skills);
  const selectedSkillNames = useSkillsStore((s) => s.selectedSkillNames);
  const toggleSkill = useSkillsStore((s) => s.toggleSkill);
  const mcpServers = useMcpServersStore((s) => s.servers);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const pendingSpotlightPrompt = useWorkstationStore(
    (s) => s.pendingSpotlightPrompt,
  );
  const consumePendingSpotlightPrompt = useWorkstationStore(
    (s) => s.consumePendingSpotlightPrompt,
  );

  const activeWorkspace =
    workspaces.find(
      (w) => w.id === (current?.workspace_id ?? activeWorkspaceId),
    ) ?? null;
  const approvalMode: ApprovalMode =
    current?.approval_mode ??
    activeWorkspace?.approvalMode ??
    defaultApprovalMode;

  const activeModel = current?.model ?? defaultModel;
  const supportsThinking = resolveModelSupportsThinking(activeModel);

  const thinkingEnabled =
    current?.thinking_enabled !== undefined
      ? Boolean(current.thinking_enabled)
      : defaultThinkingEnabled;
  const thinkingBudget = current?.thinking_budget ?? defaultThinkingBudget;
  const [budgetDraft, setBudgetDraft] = useState(thinkingBudget);

  useEffect(() => {
    setBudgetDraft(thinkingBudget);
  }, [current?.id, thinkingBudget]);

  // 切换到已有会话后清理欢迎页待生效预设
  useEffect(() => {
    if (current?.id) {
      setPendingPreset(null);
    }
  }, [current?.id]);

  useEffect(() => {
    void refreshPrompts();
  }, [refreshPrompts]);

  useEffect(() => {
    if (!pendingSpotlightPrompt || pendingSpotlightPrompt.reply?.trim()) return;
    const payload = consumePendingSpotlightPrompt();
    if (!payload?.prompt) return;
    setText(payload.prompt);
    textareaRef.current?.focus();
    showToast('已从 Spotlight 导入提问');
  }, [pendingSpotlightPrompt, consumePendingSpotlightPrompt, showToast]);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{
        type?: ContextMention['type'];
        label?: string;
        value?: string;
        content?: string;
      }>;
      const detail = custom.detail;
      if (!detail?.label || !detail?.value) return;
      setMentions((prev) => {
        if (prev.some((m) => m.value === detail.value)) return prev;
        return [
          ...prev,
          {
            id: `m_${uuid().slice(0, 8)}`,
            type: detail.type ?? 'file',
            label: detail.label!,
            value: detail.value!,
            content: detail.content,
          },
        ];
      });
      textareaRef.current?.focus();
      showToast(`已引用 @${detail.label}`);
    };
    window.addEventListener('claw:insert-mention', handler);
    return () => window.removeEventListener('claw:insert-mention', handler);
  }, [showToast]);

  const addMention = useCallback((mention: ContextMention) => {
    setMentions((prev) => {
      if (
        prev.some(
          (item) => item.type === mention.type && item.value === mention.value,
        )
      ) {
        return prev;
      }
      return [...prev, mention];
    });
  }, []);

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const lineHeight = 22;
    const maxHeight = lineHeight * MAX_ROWS + 16;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, []);

  const resetTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '';
  }, []);

  const scheduleAdjustHeight = useCallback(() => {
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(() => adjustHeight());
    } else {
      adjustHeight();
    }
  }, [adjustHeight]);

  const insertTextIntoComposer = useCallback(
    (snippet: string) => {
      if (!snippet) return;
      const el = textareaRef.current;
      setText((prev) => {
        if (
          el &&
          typeof el.selectionStart === 'number' &&
          typeof el.selectionEnd === 'number'
        ) {
          const start = el.selectionStart;
          const end = el.selectionEnd;
          if (start !== end || start < prev.length) {
            return `${prev.slice(0, start)}${snippet}${prev.slice(end)}`;
          }
        }
        if (!prev) return snippet;
        const needsBreak = snippet.includes('\n') && !prev.endsWith('\n');
        const needsSpace = !needsBreak && !/\s$/.test(prev);
        return `${prev}${needsBreak ? '\n' : needsSpace ? ' ' : ''}${snippet}`;
      });
      scheduleAdjustHeight();
      textareaRef.current?.focus();
    },
    [scheduleAdjustHeight],
  );

  const attachState = useAttachmentsAndPaste({
    text,
    setText,
    attachments,
    setAttachments,
    addMention,
    setActiveNavView,
    showToast,
    insertTextIntoComposer,
    scheduleAdjustHeight,
    fileInputRef,
  });

  const { setAttachMenuOpen, setSmartPaste, setPreviewAttachmentId } =
    attachState;

  const clearDraft = useCallback(() => {
    setText('');
    setAttachments([]);
    setMentions([]);
    setPendingPreset(null);
    setSmartPaste(null);
    setPreviewAttachmentId(null);
  }, [setPreviewAttachmentId, setSmartPaste]);

  const openUrlInput = useCallback(() => setUrlInputOpen(true), []);

  const launchMissionFromSlash = useCallback(
    async (rawGoal: string) => {
      const goal = rawGoal.trim();
      resetTextareaHeight();
      clearDraft();
      setActiveNavView('missions');
      if (!goal) {
        showToast(t('chat.missionOpenedToast'));
        return;
      }
      try {
        const { useMissionsStore } = await import('@/stores/missions');
        await useMissionsStore.getState().createMissionFromGoal({
          goal,
          workspaceId: activeWorkspaceId,
        });
        showToast(t('chat.missionCreatedToast'));
      } catch (err) {
        console.warn('create mission from /mission failed', err);
      }
    },
    [
      activeWorkspaceId,
      clearDraft,
      resetTextareaHeight,
      setActiveNavView,
      showToast,
      t,
    ],
  );

  const rawPopovers = useComposerPopovers({
    text,
    setText,
    activeWorkspace,
    activeWorkspaceId,
    fileTree,
    knowledgeBases,
    selectedKbIds,
    toggleSelectedKb,
    skills,
    selectedSkillNames,
    toggleSkill,
    mcpServers,
    currentTitle: current?.title,
    addMention,
    compactConversation,
    createNew,
    setActiveNavView,
    showToast,
    onOpenUrlInput: openUrlInput,
    onClearDraft: clearDraft,
  });

  const popovers = useMemo(() => {
    if (!rawPopovers.isSlashOpen) return rawPopovers;
    const raw = text.slice(1).trim();
    const cmdToken = raw.split(/\s+/)[0]?.toLocaleLowerCase() ?? '';
    const desc = t('chat.slashMissionDesc');
    const matchesMission =
      !cmdToken ||
      'mission'.includes(cmdToken) ||
      desc.toLocaleLowerCase().includes(cmdToken) ||
      '任务'.includes(cmdToken);

    if (!matchesMission) return rawPopovers;

    const missionOption: SlashOption = {
      id: 'slash-mission',
      command: '/mission',
      label: '/mission',
      description: desc,
      badge: 'AGI',
      icon: OrbitIcon,
      onExecute: (rest) => launchMissionFromSlash(rest),
    };
    const slashOptions = [missionOption, ...rawPopovers.slashOptions];
    return {
      ...rawPopovers,
      slashOptions,
      activePopoverCount: slashOptions.length,
    };
  }, [launchMissionFromSlash, rawPopovers, t, text]);

  const voice = useVoiceInput({ insertTextIntoComposer, showToast });

  const actions = useComposerActions({
    text,
    setText,
    attachments,
    setAttachments,
    mentions,
    setMentions,
    pendingPreset,
    setPendingPreset,
    urlInputOpen,
    setUrlInputOpen,
    urlDraft,
    setUrlDraft,
    setFetchingUrl,
    budgetOpen,
    setBudgetOpen,
    setBudgetDraft,
    attachMenuOpen: attachState.attachMenuOpen,
    setAttachMenuOpen,
    previewAttachmentId: attachState.previewAttachmentId,
    setPreviewAttachmentId,
    textareaRef,
    current,
    prompts,
    isStreaming,
    thinkingEnabled,
    sendShortcut,
    activeWorkspaceId,
    popovers,
    send,
    cancel,
    createNew,
    updateConv,
    setDefaultThinkingEnabled,
    setDefaultThinkingBudget,
    toggleSkill,
    setActiveNavView,
    addMention,
    clearDraft,
    adjustHeight,
    resetTextareaHeight,
    showToast,
    onSend,
  });

  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim();
    if (trimmed.toLocaleLowerCase() === '/mission' || /^\/mission\s+/i.test(trimmed)) {
      const goal = trimmed.replace(/^\/mission\b/i, '').trim();
      await launchMissionFromSlash(goal);
      return;
    }
    await actions.submit();
  }, [actions, launchMissionFromSlash, text]);

  const handleTextareaKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (
        sendShortcut === 'enter' &&
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.nativeEvent.isComposing
      ) {
        const trimmed = text.trim();
        if (
          trimmed.toLocaleLowerCase() === '/mission' ||
          /^\/mission\s+/i.test(trimmed)
        ) {
          e.preventDefault();
          const goal = trimmed.replace(/^\/mission\b/i, '').trim();
          void launchMissionFromSlash(goal);
          return;
        }
      }
      actions.handleKeyDown(e);
    },
    [actions, launchMissionFromSlash, sendShortcut, text],
  );

  const triggerAtMention = useCallback(() => {
    setText((prev) =>
      prev.endsWith('@')
        ? prev
        : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@`,
    );
    textareaRef.current?.focus();
  }, []);

  const canSend = Boolean(text.trim() || attachments.length > 0);
  const hasContextSignal = Boolean(
    activeWorkspace || selectedSkillNames.length > 0,
  );
  const contextTooltip = [
    activeWorkspace ? `工作区：${activeWorkspace.name}` : '未绑定工作区',
    `审批：${APPROVAL_LABELS[approvalMode]}`,
    selectedSkillNames.length > 0
      ? `${selectedSkillNames.length} 个 Skills 生效`
      : `${skills.length} 个可用 Skills`,
  ].join(' · ');

  return (
    <div
      className={cn(
        '@container shrink-0 bg-background px-3 pt-1 pb-3.5 @[520px]:px-6 @[520px]:pb-4',
        className,
      )}
    >
      <div className="relative mx-auto w-full max-w-3xl">
        <MentionSlashPopover
          isAtOpen={popovers.isAtOpen}
          isSlashOpen={popovers.isSlashOpen}
          text={text}
          mentionOptions={popovers.mentionOptions}
          slashOptions={popovers.slashOptions}
          popoverIndex={popovers.popoverIndex}
          onHoverIndex={popovers.setPopoverIndex}
          onOptionRef={(idx, el) => {
            popovers.popoverOptionRefs.current[idx] = el;
          }}
        />

        {(urlInputOpen ||
          attachState.smartPaste !== null ||
          voice.voicePhase !== 'idle') && (
          <Suspense fallback={null}>
            <SmartPasteBars
              urlInputOpen={urlInputOpen}
              urlDraft={urlDraft}
              fetchingUrl={fetchingUrl}
              onUrlDraftChange={setUrlDraft}
              onFetchInlineUrl={() => void actions.handleFetchInlineUrl()}
              onCloseUrlInput={() => setUrlInputOpen(false)}
              smartPaste={attachState.smartPaste}
              smartPasteBusy={attachState.smartPasteBusy}
              onDismissSmartPaste={() => setSmartPaste(null)}
              onHandoffToMedia={attachState.handleHandoffToMedia}
              onFallbackPasteText={attachState.dismissSmartPasteAndFallbackText}
              onUndoPastedImages={attachState.undoSmartPasteImages}
              onAttachSmartPasteFiles={(files) =>
                void attachState.handleSmartPasteAttachFiles(files)
              }
              onInsertSmartPastePaths={(files) => {
                insertTextIntoComposer(files.map((item) => item.path).join('\n'));
                setSmartPaste(null);
                showToast('已插入本地文件路径');
              }}
              onFetchSmartPasteImageUrl={(url) =>
                void attachState.handleSmartPasteFetchImageUrl(url)
              }
              onSmartPasteImageUrlToI2i={(url) =>
                void attachState.handleSmartPasteImageUrlToI2i(url)
              }
              onFetchSmartPasteWebUrl={(url) =>
                void attachState.handleSmartPasteFetchWebUrl(url)
              }
              onCollapseLongText={attachState.handleSmartPasteCollapseLongText}
              voicePhase={voice.voicePhase}
              voiceInterimText={voice.voiceInterimText}
            />
          </Suspense>
        )}

        {/* 统一 2-Tier 命令卡片 */}
        <div
          data-testid="composer-card"
          onDragOver={(e) => {
            e.preventDefault();
            attachState.setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              attachState.setDragging(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            attachState.setDragging(false);
            if (e.dataTransfer.files?.length) {
              void attachState.appendFiles(e.dataTransfer.files);
            }
          }}
          className={cn(
            'relative rounded-2xl border border-border bg-card shadow-xs transition-all',
            'focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12',
            attachState.dragging && 'border-dashed border-primary bg-primary/5',
            error && 'border-destructive/50',
          )}
        >
          {attachState.dragging && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-primary/10 text-xs font-medium text-primary backdrop-blur-[1px]">
              释放图片或文档以添加到对话
            </div>
          )}

          {/* Tier 1: 上层附件胶囊 + 宽敞文本输入框 */}
          <div className="px-3 pt-2.5 pb-1 @[520px]:px-3.5 @[520px]:pt-3 @[520px]:pb-1.5">
            <AttachmentStrip
              pendingPreset={pendingPreset}
              mentions={mentions}
              attachments={attachments}
              onRemovePendingPreset={() => setPendingPreset(null)}
              onRemoveMention={(id) =>
                setMentions((prev) => prev.filter((m) => m.id !== id))
              }
              onPreviewAttachment={setPreviewAttachmentId}
              onRemoveAttachment={attachState.removeAttachmentById}
            />

            <Textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                adjustHeight();
              }}
              onKeyDown={handleTextareaKeyDown}
              onPaste={attachState.handlePaste}
              placeholder={
                isStreaming
                  ? '回复生成中，可提前输入下一条追问…'
                  : '向 Claw 提问，粘贴图片/文件，输入 @ 引用上下文或 / 触发技能…'
              }
              rows={2}
              className="min-h-[46px] w-full resize-none border-0 bg-transparent px-0.5 py-0.5 text-sm leading-6 shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
            />
          </div>

          <ComposerToolbar
            fileInputRef={fileInputRef}
            onFilesSelected={(files) => void attachState.appendFiles(files)}
            attachmentMenu={{
              open: attachState.attachMenuOpen,
              onOpenChange: attachState.handleAttachMenuOpenChange,
              clipboardSnapshot: attachState.clipboardSnapshot,
              clipboardLoading: attachState.clipboardLoading,
              clipboardActionBusy: attachState.clipboardActionBusy,
              showClipboardFilesCard: attachState.showClipboardFilesCard,
              onRefreshClipboard: () =>
                void attachState.refreshClipboardSnapshot({ manual: true }),
              onAttachFiles: (files, preloadedImage) =>
                void attachState.handleClipboardAttachFiles(
                  files,
                  preloadedImage,
                ),
              onInsertClipboardPaths: (files) => {
                insertTextIntoComposer(files.map((f) => f.path).join('\n'));
                setAttachMenuOpen(false);
                showToast('已插入剪贴板文件路径');
              },
              onAttachClipboardImage: attachState.handleClipboardAttachImage,
              onHandoffToMedia: attachState.handleHandoffToMedia,
              onFetchClipboardImageUrl: (url) =>
                void attachState.handleClipboardFetchImageUrl(url),
              onFetchClipboardWebUrl: (url) =>
                void attachState.handleClipboardFetchWebUrl(url),
              onAddClipboardTextCard: attachState.handleClipboardAddTextCard,
              onInsertClipboardText: (content) => {
                insertTextIntoComposer(content);
                setAttachMenuOpen(false);
              },
              onPickAttachmentByCategory: (category) =>
                void attachState.handlePickAttachmentByCategory(category),
              onTriggerAtMention: () => {
                setAttachMenuOpen(false);
                triggerAtMention();
              },
              onOpenUrlInput: () => {
                setAttachMenuOpen(false);
                setUrlInputOpen(true);
              },
            }}
            isStreaming={isStreaming}
            canSend={canSend}
            sendShortcut={sendShortcut}
            supportsThinking={supportsThinking}
            thinkingEnabled={thinkingEnabled}
            budgetOpen={budgetOpen}
            budgetDraft={budgetDraft}
            onBudgetOpenChange={setBudgetOpen}
            onBudgetDraftChange={setBudgetDraft}
            onToggleThinking={() => void actions.handleToggleThinking()}
            onSaveThinkingBudget={(budget) =>
              void actions.handleSaveThinkingBudget(budget)
            }
            onTriggerAt={triggerAtMention}
            onTriggerSlash={() => {
              setText('/');
              textareaRef.current?.focus();
            }}
            onLaunchMedia={actions.handleLaunchMedia}
            toast={toast}
            prompts={prompts}
            onApplyPreset={(id) => void actions.applyPreset(id)}
            hasContextSignal={hasContextSignal}
            contextTooltip={contextTooltip}
            onOpenAgentsView={() => setActiveNavView('agents')}
            voicePhase={voice.voicePhase}
            voiceSeconds={voice.voiceSeconds}
            onToggleVoice={() => void voice.handleVoiceToggle()}
            onCancel={cancel}
            onSubmit={() => void handleSubmit()}
          />
        </div>
      </div>

      <AttachmentPreviewDialog
        attachment={attachState.previewAttachment}
        copied={attachState.copiedPreview}
        onClose={() => setPreviewAttachmentId(null)}
        onHandoffToMedia={attachState.handleHandoffToMedia}
        onCopy={(att) => void attachState.handleCopyPreviewAttachment(att)}
        onRemove={(att) => {
          attachState.removeAttachmentById(att.id);
          setPreviewAttachmentId(null);
          showToast(`已移除附件 ${att.name}`);
        }}
      />
    </div>
  );
}
