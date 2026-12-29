import { useCallback, useEffect, useMemo } from 'react';

import { useArtifactsStore } from '@/stores/artifacts';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';

import { conversationApi, messageApi } from '@/lib/db';

import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { Conversation, Message, UpdateConversationInput } from '@/types/conversation';
import type { ApprovalMode, Attachment } from '@/types/workstation';

function safeParseJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * 把后端 Message 还原成 ChatMessage（保留 parentId / attachments / usage）
 */
function restoreMessage(m: Message): ChatMessage {
  const content = safeParseJson<ContentBlock[]>(m.content) ?? [];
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
 * 会话操作 hook(v1.3 重构)
 *
 * 设计要点:
 * - 跨 store 全部 selector 化,避免整订阅导致流式时整 hook 重渲
 * - 删除 `createUserMessage` / `createAssistantPlaceholder` / `finalizeAssistantMessage`
 *   三个死函数(useChat 有同名但不同实现的私有函数,grep 全仓 0 调用)
 * - 暴露扁平 API,不再包裹"store-like"对象,调用方按需取字段
 */
export function useConversations() {
  // 用 selector 拿稳定的 action 引用,避免每次 store 更新导致 useEffect 死循环刷 SQL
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

  // v1.3:跨 store 拆 selector,避免 useChatStore() 裸订阅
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

  // 当前会话的派生值(用 useMemo 锁住,避免每次 render 重新 find)
  const current = useMemo(
    () => list.find((c) => c.id === currentId) ?? null,
    [list, currentId],
  );

  const selectConversation = useCallback(
    async (id: string) => {
      const conv = list.find((c) => c.id === id);
      if (!conv) return;
      setCurrentStore(id);
      const messages = await messageApi.list(id);
      setChatConversation(id, messages.map(restoreMessage));
      // 懒加载该会话的 Artifacts 与 FileCheckpoints（忽略失败以免影响切换）
      void useArtifactsStore.getState().loadForConversation(id).catch(() => {});
      void useCheckpointsStore.getState().loadForConversation(id).catch(() => {});
    },
    [list, setCurrentStore, setChatConversation],
  );

  const createNew = useCallback(
    async (params?: {
      model?: string;
      systemPrompt?: string | null;
      workspaceId?: string | null;
      agentProfileId?: string | null;
      approvalMode?: ApprovalMode;
    }) => {
      const model = params?.model ?? defaultModel;
      const title = '新会话';
      const conv = await conversationApi.create({
        title,
        model,
        system_prompt: params?.systemPrompt ?? null,
        thinking_enabled: false,
        thinking_budget: null,
        ...(params?.workspaceId !== undefined ? { workspace_id: params.workspaceId } : {}),
        ...(params?.agentProfileId !== undefined
          ? { agent_profile_id: params.agentProfileId }
          : {}),
        ...(params?.approvalMode !== undefined
          ? { approval_mode: params.approvalMode }
          : {}),
      });
      upsertStore(conv);
      setCurrentStore(conv.id);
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
