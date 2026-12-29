import { useCallback, useEffect, useMemo } from 'react';

import { useApprovalsStore } from '@/stores/approvals';
import { useArtifactsStore } from '@/stores/artifacts';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';

import { conversationApi, messageApi } from '@/lib/db';

import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { Conversation, Message, UpdateConversationInput } from '@/types/conversation';
import type { ApprovalMode, Attachment } from '@/types/workstation';

let selectConversationSeq = 0;

function safeParseJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * 把后端 SQLite `Message` 完整还原为前端 `ChatMessage`：
 * - 兼容 JSON `ContentBlock[]` 与历史纯文本 `m.content`；
 * - 兜底恢复 `m.thinking`、`m.tool_calls`、`m.tool_results`、`m.attachments` 与 `m.usage`，
 *   避免重载后丢失工具结果或思考块导致续聊 400。
 */
export function restoreMessage(m: Message): ChatMessage {
  const parsedContent = safeParseJson<unknown>(m.content);
  let content: ContentBlock[];
  if (Array.isArray(parsedContent)) {
    content = (parsedContent as ContentBlock[]).slice();
  } else if (typeof m.content === 'string' && m.content.trim().length > 0) {
    content = [{ type: 'text', text: m.content }];
  } else {
    content = [];
  }

  // 兜底恢复 m.thinking（若 content 中无 thinking 块则前置注入）
  if (
    typeof m.thinking === 'string' &&
    m.thinking.length > 0 &&
    !content.some((b) => b.type === 'thinking')
  ) {
    content.unshift({ type: 'thinking', thinking: m.thinking });
  }

  // 兜底恢复 m.tool_calls（去重补齐缺失的 tool_use 块）
  const parsedToolCalls = safeParseJson<unknown>(m.tool_calls);
  if (Array.isArray(parsedToolCalls)) {
    const existingToolUseIds = new Set(
      content
        .filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
        .map((b) => b.id),
    );
    for (const rawItem of parsedToolCalls) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const id = typeof item.id === 'string' ? item.id : '';
      const name = typeof item.name === 'string' ? item.name : '';
      if (!id || !name || existingToolUseIds.has(id)) continue;
      existingToolUseIds.add(id);
      content.push({
        type: 'tool_use',
        id,
        name,
        input: item.input ?? item.arguments ?? {},
      });
    }
  }

  // 兜底恢复 m.tool_results（去重补齐缺失的 tool_result 块）
  const parsedToolResults = safeParseJson<unknown>(m.tool_results);
  if (Array.isArray(parsedToolResults)) {
    const existingResultIds = new Set(
      content
        .filter(
          (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
        )
        .map((b) => b.tool_use_id),
    );
    for (const rawItem of parsedToolResults) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const item = rawItem as Record<string, unknown>;
      const toolUseId =
        typeof item.tool_use_id === 'string'
          ? item.tool_use_id
          : typeof item.toolUseId === 'string'
            ? item.toolUseId
            : '';
      if (!toolUseId || existingResultIds.has(toolUseId)) continue;
      existingResultIds.add(toolUseId);
      content.push({
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: typeof item.content === 'string' ? item.content : JSON.stringify(item.content ?? ''),
        ...(typeof item.is_error === 'boolean'
          ? { is_error: item.is_error }
          : typeof item.isError === 'boolean'
            ? { is_error: item.isError }
            : {}),
      });
    }
  }

  const attachments = safeParseJson<Attachment[]>(m.attachments);
  const usage = safeParseJson<Usage>(m.usage);
  return {
    id: m.id,
    parentId: m.parent_id,
    role: m.role as ChatMessage['role'],
    content,
    model: m.model ?? undefined,
    ...(attachments ? { attachments } : {}),
    ...(usage ? { usage } : {}),
    createdAt: m.created_at,
  };
}

function toLocalConversationPatch(input: UpdateConversationInput): Partial<Conversation> {
  const patch: Partial<Conversation> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.model !== undefined) patch.model = input.model;
  if (input.system_prompt !== undefined) patch.system_prompt = input.system_prompt;
  if (input.thinking_enabled !== undefined) {
    patch.thinking_enabled = input.thinking_enabled ? 1 : 0;
  }
  if (input.thinking_budget !== undefined) patch.thinking_budget = input.thinking_budget;
  if (input.workspace_id !== undefined) patch.workspace_id = input.workspace_id;
  if (input.agent_profile_id !== undefined) patch.agent_profile_id = input.agent_profile_id;
  if (input.approval_mode !== undefined) patch.approval_mode = input.approval_mode;
  if (input.pinned !== undefined) patch.pinned = input.pinned ? 1 : 0;
  if (input.tags !== undefined) patch.tags = input.tags;
  return patch;
}

/**
 * 会话操作 hook
 */
export function useConversations() {
  const setListStore = useConversationsStore((s) => s.setList);
  const setLoadingStore = useConversationsStore((s) => s.setLoading);
  const list = useConversationsStore((s) => s.list);
  const currentId = useConversationsStore((s) => s.currentId);
  const loading = useConversationsStore((s) => s.loading);
  const upsertStore = useConversationsStore((s) => s.upsert);
  const patchLocalStore = useConversationsStore((s) => s.patchLocal);
  const removeStore = useConversationsStore((s) => s.remove);
  const removeManyStore = useConversationsStore((s) => s.removeMany);
  const setCurrentStore = useConversationsStore((s) => s.setCurrent);

  const setChatConversation = useChatStore((s) => s.setConversation);
  const clearChat = useChatStore((s) => s.clear);

  const defaultModel = useSettingsStore((s) => s.defaultModel);

  const refresh = useCallback(async () => {
    setLoadingStore(true);
    try {
      const result = await conversationApi.list();
      setListStore(result);
    } finally {
      setLoadingStore(false);
    }
  }, [setListStore, setLoadingStore]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const current = useMemo(
    () => list.find((c) => c.id === currentId) ?? null,
    [list, currentId],
  );

  const selectConversation = useCallback(
    async (id: string) => {
      const conv = useConversationsStore.getState().list.find((c) => c.id === id);
      if (!conv) return;
      const reqSeq = ++selectConversationSeq;
      setCurrentStore(id);
      useApprovalsStore.getState().syncConversationSession(id);
      const messages = await messageApi.list(id);
      // 递增序号防异步竞态：丢弃已被更新切换取代的慢查询结果
      if (
        reqSeq !== selectConversationSeq ||
        useConversationsStore.getState().currentId !== id
      ) {
        return;
      }
      setChatConversation(id, messages.map(restoreMessage));
      // 懒加载该会话的 Artifacts 与 FileCheckpoints（忽略失败以免影响切换）
      void useArtifactsStore.getState().loadForConversation(id).catch(() => {});
      void useCheckpointsStore.getState().loadForConversation(id).catch(() => {});
    },
    [setCurrentStore, setChatConversation],
  );

  const createNew = useCallback(
    async (params?: {
      model?: string;
      systemPrompt?: string | null;
      workspaceId?: string | null;
      agentProfileId?: string | null;
      approvalMode?: ApprovalMode;
    }) => {
      const settings = useSettingsStore.getState();
      const model = params?.model ?? defaultModel;
      const title = '新会话';
      const conv = await conversationApi.create({
        title,
        model,
        system_prompt: params?.systemPrompt ?? null,
        thinking_enabled: settings.defaultThinkingEnabled,
        thinking_budget: settings.defaultThinkingEnabled
          ? settings.defaultThinkingBudget
          : null,
        approval_mode: params?.approvalMode ?? settings.defaultApprovalMode,
        ...(params?.workspaceId !== undefined ? { workspace_id: params.workspaceId } : {}),
        ...(params?.agentProfileId !== undefined
          ? { agent_profile_id: params.agentProfileId }
          : {}),
      });
      upsertStore(conv);
      selectConversationSeq += 1;
      setCurrentStore(conv.id);
      useApprovalsStore.getState().syncConversationSession(conv.id);
      setChatConversation(conv.id, []);
      return conv;
    },
    [upsertStore, setCurrentStore, setChatConversation, defaultModel],
  );

  const update = useCallback(
    async (input: UpdateConversationInput) => {
      const previous = patchLocalStore(input.id, toLocalConversationPatch(input));
      try {
        await conversationApi.update(input);
        const updated = await conversationApi.get(input.id);
        upsertStore(updated);
      } catch (err) {
        if (previous) upsertStore(previous);
        throw err;
      }
    },
    [patchLocalStore, upsertStore],
  );

  const remove = useCallback(
    async (id: string) => {
      await conversationApi.remove(id);
      removeStore(id);
      if (currentId === id) {
        useApprovalsStore.getState().syncConversationSession(null);
        clearChat();
      }
    },
    [removeStore, clearChat, currentId],
  );

  const removeMany = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      await conversationApi.removeMany(ids);
      removeManyStore(ids);
      if (currentId && ids.includes(currentId)) {
        useApprovalsStore.getState().syncConversationSession(null);
        clearChat();
      }
    },
    [removeManyStore, clearChat, currentId],
  );

  return {
    list,
    currentId,
    current,
    loading,
    refresh,
    selectConversation,
    createNew,
    update,
    remove,
    removeMany,
  };
}

export type { Conversation };
