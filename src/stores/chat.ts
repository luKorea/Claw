import { create } from 'zustand';

import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';

export const ROOT_PARENT_KEY = '__root__';

export interface ActiveSubagentRun {
  toolUseId: string;
  subagentId: string;
  task: string;
  role?: string;
  model: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  turns?: number;
}

export interface BranchSiblingInfo {
  siblings: ChatMessage[];
  index: number;
  total: number;
}

function parentKeyOf(parentId?: string | null): string {
  return parentId ?? ROOT_PARENT_KEY;
}

/**
 * 从全量消息集合计算当前激活分支的线性 `messages` 列表。
 *
 * - 若所有消息均无 `parentId` 且无多根分叉（兼容旧平面消息结构），直接返回原顺序数组。
 * - 若存在 `parentId` 树结构，则沿 `activeBranchByParent` 逐层选中子节点（未指定时默认选最新创建的兄弟节点）。
 */
export function computeActiveBranch(
  allMessages: readonly ChatMessage[],
  activeBranchByParent: Readonly<Record<string, string>>,
): ChatMessage[] {
  if (allMessages.length === 0) return [];

  const hasAnyParent = allMessages.some((m) => m.parentId !== undefined && m.parentId !== null);
  if (!hasAnyParent) {
    // 只有当存在显式根分支选择时才切分支，否则保持平面会话 100% 兼容
    const explicitRoot = activeBranchByParent[ROOT_PARENT_KEY];
    if (!explicitRoot) {
      return [...allMessages];
    }
    const chosen = allMessages.find((m) => m.id === explicitRoot);
    return chosen ? [chosen] : [...allMessages];
  }

  const childrenByParent = new Map<string, ChatMessage[]>();
  const idSet = new Set(allMessages.map((m) => m.id));

  for (const msg of allMessages) {
    // 若 parentId 指向已被删除的消息，视为根节点避免孤儿消息丢失
    const key =
      msg.parentId && idSet.has(msg.parentId) ? msg.parentId : ROOT_PARENT_KEY;
    const list = childrenByParent.get(key) ?? [];
    list.push(msg);
    childrenByParent.set(key, list);
  }

  const path: ChatMessage[] = [];
  const visited = new Set<string>();
  let currentParent = ROOT_PARENT_KEY;

  while (true) {
    const siblings = childrenByParent.get(currentParent);
    if (!siblings || siblings.length === 0) break;

    const preferredId = activeBranchByParent[currentParent];
    const selected =
      (preferredId ? siblings.find((m) => m.id === preferredId) : undefined) ??
      siblings[siblings.length - 1]!;

    if (visited.has(selected.id)) break;
    visited.add(selected.id);
    path.push(selected);
    currentParent = selected.id;
  }

  return path;
}

/** 查询某条消息在同一父节点下的全部兄弟节点及当前索引（供 UI 渲染 `2 / 3` 分支切换器）。 */
export function getSiblingInfo(
  allMessages: readonly ChatMessage[],
  messageId: string,
): BranchSiblingInfo {
  const target = allMessages.find((m) => m.id === messageId);
  if (!target) return { siblings: [], index: -1, total: 0 };

  const hasAnyParent = allMessages.some((m) => m.parentId !== undefined && m.parentId !== null);
  if (!hasAnyParent && target.parentId === undefined) {
    return { siblings: [target], index: 0, total: 1 };
  }

  const key = parentKeyOf(target.parentId);
  const siblings = allMessages.filter((m) => parentKeyOf(m.parentId) === key);
  const index = siblings.findIndex((m) => m.id === messageId);
  return { siblings, index, total: siblings.length };
}

export interface ChatState {
  /** 当前会话 id */
  conversationId: string | null;
  /** 当前激活分支的线性消息列表（保持与所有既有组件 100% 兼容） */
  messages: ChatMessage[];
  /** 当前会话的全部消息（含所有历史分支） */
  allMessages: ChatMessage[];
  /** 每个父节点 ID 下当前选中的子消息 ID */
  activeBranchByParent: Record<string, string>;
  /** 正在运行或本轮完成的子代理状态 */
  activeSubagents: ActiveSubagentRun[];
  /** 是否正在流式输出 */
  isStreaming: boolean;
  /** 错误信息 */
  error: string | null;
  /** 最近一次 usage */
  lastUsage: Usage | null;

  setConversation: (id: string | null, messages?: ChatMessage[]) => void;
  appendMessage: (msg: ChatMessage) => void;
  updateMessage: (id: string, updater: (m: ChatMessage) => ChatMessage) => void;
  removeMessage: (id: string) => void;
  appendContentBlock: (messageId: string, block: ContentBlock) => void;
  finalizeMessage: (messageId: string, usage?: Usage | null) => void;
  switchBranch: (messageId: string) => void;
  getSiblings: (messageId: string) => BranchSiblingInfo;
  setSubagentStart: (run: Omit<ActiveSubagentRun, 'status'>) => void;
  setSubagentDone: (
    toolUseId: string,
    result: { ok: boolean; summary: string; turns: number },
  ) => void;
  clearSubagents: () => void;
  setStreaming: (streaming: boolean) => void;
  setError: (error: string | null) => void;
  clear: () => void;
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversationId: null,
  messages: [],
  allMessages: [],
  activeBranchByParent: {},
  activeSubagents: [],
  isStreaming: false,
  error: null,
  lastUsage: null,

  setConversation: (id, messages = []) => {
    const activeBranchByParent: Record<string, string> = {};
    const computed = computeActiveBranch(messages, activeBranchByParent);
    set({
      conversationId: id,
      allMessages: messages,
      messages: computed,
      activeBranchByParent,
      activeSubagents: [],
      error: null,
      lastUsage: null,
    });
  },

  appendMessage: (msg) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      const nextAll = [...baseAll, msg];
      const nextBranch =
        msg.parentId !== undefined
          ? {
              ...s.activeBranchByParent,
              [parentKeyOf(msg.parentId)]: msg.id,
            }
          : s.activeBranchByParent;
      return {
        allMessages: nextAll,
        activeBranchByParent: nextBranch,
        messages: computeActiveBranch(nextAll, nextBranch),
      };
    }),

  updateMessage: (id, updater) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      const nextAll = baseAll.map((m) => (m.id === id ? updater(m) : m));
      return {
        allMessages: nextAll,
        messages: computeActiveBranch(nextAll, s.activeBranchByParent),
      };
    }),

  removeMessage: (id) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      if (!baseAll.some((m) => m.id === id)) return s;
      const nextAll = baseAll.filter((m) => m.id !== id);
      const nextBranch: Record<string, string> = {};
      for (const [parentKey, childId] of Object.entries(s.activeBranchByParent)) {
        if (parentKey === id || childId === id) continue;
        nextBranch[parentKey] = childId;
      }
      return {
        allMessages: nextAll,
        activeBranchByParent: nextBranch,
        messages: computeActiveBranch(nextAll, nextBranch),
      };
    }),

  appendContentBlock: (messageId, block) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      const nextAll = baseAll.map((m) =>
        m.id === messageId
          ? { ...m, content: [...m.content, block], streaming: true }
          : m,
      );
      return {
        allMessages: nextAll,
        messages: computeActiveBranch(nextAll, s.activeBranchByParent),
      };
    }),

  finalizeMessage: (messageId, usage = null) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      const nextAll = baseAll.map((m) =>
        m.id === messageId
          ? { ...m, streaming: false, ...(usage ? { usage } : {}) }
          : m,
      );
      return {
        allMessages: nextAll,
        messages: computeActiveBranch(nextAll, s.activeBranchByParent),
        lastUsage: usage ?? s.lastUsage,
      };
    }),

  switchBranch: (messageId) =>
    set((s) => {
      const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
      const target = baseAll.find((m) => m.id === messageId);
      if (!target) return s;
      const nextBranch = {
        ...s.activeBranchByParent,
        [parentKeyOf(target.parentId)]: target.id,
      };
      return {
        activeBranchByParent: nextBranch,
        messages: computeActiveBranch(baseAll, nextBranch),
      };
    }),

  getSiblings: (messageId) => {
    const s = get();
    const baseAll = s.allMessages.length > 0 ? s.allMessages : s.messages;
    return getSiblingInfo(baseAll, messageId);
  },

  setSubagentStart: (run) =>
    set((s) => ({
      activeSubagents: [
        ...s.activeSubagents.filter((item) => item.toolUseId !== run.toolUseId),
        { ...run, status: 'running' },
      ],
    })),

  setSubagentDone: (toolUseId, result) =>
    set((s) => ({
      activeSubagents: s.activeSubagents.map((item) =>
        item.toolUseId === toolUseId
          ? {
              ...item,
              status: result.ok ? 'done' : 'error',
              summary: result.summary,
              turns: result.turns,
            }
          : item,
      ),
    })),

  clearSubagents: () => set({ activeSubagents: [] }),

  setStreaming: (isStreaming) => set({ isStreaming }),
  setError: (error) => set({ error }),
  clear: () =>
    set({
      conversationId: null,
      messages: [],
      allMessages: [],
      activeBranchByParent: {},
      activeSubagents: [],
      isStreaming: false,
      error: null,
      lastUsage: null,
    }),
}));
