import {
  useCallback,
  type Dispatch,
  type KeyboardEvent,
  type RefObject,
  type SetStateAction,
} from 'react';
import { useHotkeys } from 'react-hotkeys-hook';

import type { PromptPreset } from '@/lib/prompts';
import { uuid } from '@/lib/utils';
import { webFetch } from '@/lib/workstation';
import { useMediaStore } from '@/stores/media';
import type { Conversation, UpdateConversationInput } from '@/types/conversation';
import type {
  Attachment,
  ContextMention,
  SendShortcutMode,
  WorkstationNavView,
} from '@/types/workstation';

import {
  exportConversationMarkdown,
  hasOpenOverlayDialogOrPopover,
} from './attachments';
import type { PendingPreset } from './types';
import type { UseComposerPopoversResult } from './useComposerPopovers';

interface SendMessageArgs {
  text: string;
  system?: string | null;
  attachments?: Attachment[];
  mentions?: ContextMention[];
}

interface UseComposerActionsOptions {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  attachments: Attachment[];
  setAttachments: Dispatch<SetStateAction<Attachment[]>>;
  mentions: ContextMention[];
  setMentions: Dispatch<SetStateAction<ContextMention[]>>;
  pendingPreset: PendingPreset | null;
  setPendingPreset: Dispatch<SetStateAction<PendingPreset | null>>;
  urlInputOpen: boolean;
  setUrlInputOpen: Dispatch<SetStateAction<boolean>>;
  urlDraft: string;
  setUrlDraft: Dispatch<SetStateAction<string>>;
  setFetchingUrl: Dispatch<SetStateAction<boolean>>;
  budgetOpen: boolean;
  setBudgetOpen: Dispatch<SetStateAction<boolean>>;
  setBudgetDraft: Dispatch<SetStateAction<number>>;
  attachMenuOpen: boolean;
  setAttachMenuOpen: Dispatch<SetStateAction<boolean>>;
  previewAttachmentId: string | null;
  setPreviewAttachmentId: Dispatch<SetStateAction<string | null>>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  current: Conversation | null;
  prompts: readonly PromptPreset[];
  isStreaming: boolean;
  thinkingEnabled: boolean;
  sendShortcut: SendShortcutMode;
  activeWorkspaceId: string | null;
  popovers: UseComposerPopoversResult;
  send: (args: SendMessageArgs) => Promise<void>;
  cancel: () => void;
  createNew: (opts?: { workspaceId?: string | null }) => Promise<unknown>;
  updateConv: (input: UpdateConversationInput) => Promise<unknown>;
  setDefaultThinkingEnabled: (enabled: boolean) => void;
  setDefaultThinkingBudget: (budget: number) => void;
  toggleSkill: (name: string) => void;
  setActiveNavView: (view: WorkstationNavView) => void;
  addMention: (mention: ContextMention) => void;
  clearDraft: () => void;
  adjustHeight: () => void;
  resetTextareaHeight: () => void;
  showToast: (message: string) => void;
  onSend?: () => void;
}

/**
 * Encapsulates composer submission, slash command execution, prompt presets,
 * thinking toggles, inline URL fetch, hotkeys, and textarea keyboard handling.
 */
export function useComposerActions({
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
  attachMenuOpen,
  setAttachMenuOpen,
  previewAttachmentId,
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
}: UseComposerActionsOptions) {
  const handleFetchInlineUrl = useCallback(async () => {
    const trimmed = urlDraft.trim();
    if (!trimmed) return;
    setFetchingUrl(true);
    try {
      const res = await webFetch(trimmed);
      addMention({
        id: `m_${uuid().slice(0, 8)}`,
        type: 'url',
        label: res.title || trimmed,
        value: res.finalUrl || trimmed,
        content: res.contentMarkdown,
      });
      setUrlDraft('');
      setUrlInputOpen(false);
      showToast(`已抓取网页：${res.title || trimmed}`);
    } catch {
      showToast('抓取网页失败，请检查 URL');
    } finally {
      setFetchingUrl(false);
    }
  }, [addMention, setFetchingUrl, setUrlDraft, setUrlInputOpen, showToast, urlDraft]);

  const handleToggleThinking = useCallback(async () => {
    const nextEnabled = !thinkingEnabled;
    if (current) {
      await updateConv({ id: current.id, thinking_enabled: nextEnabled });
    } else {
      setDefaultThinkingEnabled(nextEnabled);
    }
  }, [current, setDefaultThinkingEnabled, thinkingEnabled, updateConv]);

  const handleSaveThinkingBudget = useCallback(
    async (rawBudget: number) => {
      const clamped = Math.max(1024, Math.min(64000, Math.round(rawBudget)));
      setBudgetDraft(clamped);
      if (current) {
        await updateConv({ id: current.id, thinking_budget: clamped });
      } else {
        setDefaultThinkingBudget(clamped);
      }
    },
    [current, setBudgetDraft, setDefaultThinkingBudget, updateConv],
  );

  const handleLaunchMedia = useCallback(
    (tab: 'image' | 'video') => {
      useMediaStore.getState().setActiveTab(tab);
      setActiveNavView('media');
    },
    [setActiveNavView],
  );

  const submit = useCallback(async () => {
    const value = text.trim();
    if ((!value && attachments.length === 0) || isStreaming) return;

    if (value.startsWith('/')) {
      const [cmdRaw, ...restParts] = value.split(/\s+/);
      const cmd = (cmdRaw ?? '').toLocaleLowerCase();
      const rest = restParts.join(' ');
      if (cmd === '/arena') {
        setText('');
        resetTextareaHeight();
        if (rest) {
          const { useArenaStore } = await import('@/stores/arena');
          useArenaStore.getState().setPrompt(rest);
        }
        setActiveNavView('arena');
        return;
      }
      if (cmd === '/clear') {
        resetTextareaHeight();
        clearDraft();
        await createNew({ workspaceId: activeWorkspaceId });
        showToast('已创建新会话');
        return;
      }
      if (cmd === '/export') {
        setText('');
        resetTextareaHeight();
        const status = await exportConversationMarkdown(
          current?.title ?? 'claw-chat',
        );
        if (status === 'saved') {
          showToast('已导出 Markdown 文件');
        } else if (status === 'empty') {
          showToast('当前会话暂无可导出消息');
        }
        return;
      }
      if (cmd.startsWith('/skill:')) {
        const skillName = cmdRaw?.slice('/skill:'.length) ?? '';
        if (skillName) {
          toggleSkill(skillName);
          setText('');
          resetTextareaHeight();
          showToast(`已切换 Skill：${skillName}`);
          return;
        }
      }
    }

    const outgoingRawText = text;
    const outgoingAttachments = attachments;
    const outgoingMentions = mentions;
    const outgoingPendingPreset = pendingPreset;

    resetTextareaHeight();
    clearDraft();

    try {
      await send({
        text: value,
        system: current?.system_prompt ?? outgoingPendingPreset?.content ?? null,
        attachments:
          outgoingAttachments.length > 0 ? outgoingAttachments : undefined,
        mentions: outgoingMentions.length > 0 ? outgoingMentions : undefined,
      });
      onSend?.();
    } catch (e) {
      // 发送首步抛错（如缺 Key / 模型配置无效）时完整回滚草稿、附件、引用与预设，不丢失用户输入
      setText((prev) => (prev ? prev : outgoingRawText));
      setAttachments((prev) => (prev.length > 0 ? prev : outgoingAttachments));
      setMentions((prev) => (prev.length > 0 ? prev : outgoingMentions));
      if (outgoingPendingPreset) {
        setPendingPreset((prev) => prev ?? outgoingPendingPreset);
      }
      if (
        typeof window !== 'undefined' &&
        typeof window.requestAnimationFrame === 'function'
      ) {
        window.requestAnimationFrame(() => adjustHeight());
      }
      console.warn('send failed', e);
    }
  }, [
    activeWorkspaceId,
    adjustHeight,
    attachments,
    clearDraft,
    createNew,
    current?.system_prompt,
    current?.title,
    isStreaming,
    mentions,
    onSend,
    pendingPreset,
    resetTextareaHeight,
    send,
    setActiveNavView,
    setAttachments,
    setMentions,
    setPendingPreset,
    setText,
    showToast,
    text,
    toggleSkill,
  ]);

  const applyPreset = useCallback(
    async (presetId: string) => {
      const preset = prompts.find((p) => p.id === presetId);
      if (!preset) {
        showToast('未找到对应预设');
        return;
      }
      if (!current) {
        setPendingPreset({
          id: preset.id,
          name: preset.name,
          content: preset.content,
        });
        showToast(`已选用预设：${preset.name}（将在发送首条消息时生效）`);
        textareaRef.current?.focus();
        return;
      }
      try {
        await updateConv({ id: current.id, system_prompt: preset.content });
        showToast(`已应用预设：${preset.name}`);
      } catch (e) {
        showToast('应用预设失败');
        console.warn('apply preset failed', e);
      }
    },
    [prompts, current, updateConv, showToast, setPendingPreset, textareaRef],
  );

  useHotkeys(
    'mod+enter',
    (e) => {
      e.preventDefault();
      if (!isStreaming) {
        void submit();
      }
    },
    { enableOnFormTags: ['TEXTAREA'] },
    [submit, isStreaming],
  );

  useHotkeys(
    'escape',
    () => {
      if (urlInputOpen) {
        setUrlInputOpen(false);
        return;
      }
      if (budgetOpen) {
        setBudgetOpen(false);
        return;
      }
      if (attachMenuOpen) {
        setAttachMenuOpen(false);
        return;
      }
      if (previewAttachmentId) {
        setPreviewAttachmentId(null);
        return;
      }
      if (popovers.activePopoverCount > 0) return;
      if (hasOpenOverlayDialogOrPopover()) return;
      if (isStreaming) cancel();
    },
    { enableOnFormTags: ['TEXTAREA'] },
    [
      isStreaming,
      cancel,
      urlInputOpen,
      budgetOpen,
      attachMenuOpen,
      previewAttachmentId,
      popovers.activePopoverCount,
      setUrlInputOpen,
      setBudgetOpen,
      setAttachMenuOpen,
      setPreviewAttachmentId,
    ],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popovers.activePopoverCount > 0 && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        popovers.shouldScrollPopoverRef.current = true;
        popovers.setPopoverIndex(
          (prev) => (prev + 1) % popovers.activePopoverCount,
        );
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        popovers.shouldScrollPopoverRef.current = true;
        popovers.setPopoverIndex(
          (prev) =>
            (prev - 1 + popovers.activePopoverCount) %
            popovers.activePopoverCount,
        );
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (popovers.isAtOpen) popovers.stripAtTrigger();
        else setText('');
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        if (popovers.isSlashOpen) {
          const item = popovers.slashOptions[popovers.popoverIndex];
          if (item) {
            const rest = text.trim().split(/\s+/).slice(1).join(' ');
            void item.onExecute(rest);
          }
        } else if (popovers.isAtOpen) {
          const item = popovers.mentionOptions[popovers.popoverIndex];
          if (item) void item.onPick();
        }
        return;
      }
    }

    if (
      sendShortcut === 'enter' &&
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      if (!isStreaming) {
        void submit();
      }
    }
  };

  return {
    handleFetchInlineUrl,
    handleToggleThinking,
    handleSaveThinkingBudget,
    handleLaunchMedia,
    submit,
    applyPreset,
    handleKeyDown,
  };
}
