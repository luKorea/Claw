import { create } from 'zustand';

import { BROWSER_DEMO_API_KEY } from '@/lib/browser-fallback';
import { resolveMaxTokens } from '@/lib/chat-engine';
import { conversationApi, messageApi } from '@/lib/db';
import { getApiKey } from '@/lib/keyring';
import {
  filterEnabledStaticProviders,
  formatProviderChatError,
  resolveRuntimeTarget,
  resolveStaticProviderOfModel,
  type ResolvedRuntimeTarget,
} from '@/lib/model-routing';
import { calculateMessageUsageCostUsd } from '@/lib/pricing';
import { buildAdapterMessages, selectAdapter, type AdapterEvent } from '@/lib/providers';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import { autoTitle, now, uuid } from '@/lib/utils';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import {
  ALL_PROVIDER_IDS,
  isCustomModelId,
  isCustomProviderId,
  type ProviderId,
} from '@/types/providers';
import type { ArenaColumnState } from '@/types/workstation';

export interface ArenaRunOptions {
  system?: string;
  thinkingBudget?: number | null;
}

export interface ArenaState {
  prompt: string;
  columns: ArenaColumnState[];
  running: boolean;
  winnerColumnId: string | null;

  setPrompt: (prompt: string) => void;
  setModels: (models: string[]) => void;
  addColumn: (model: string) => void;
  removeColumn: (columnId: string) => void;
  setColumnModel: (columnId: string, model: string) => void;
  runAll: (prompt: string, opts?: ArenaRunOptions) => Promise<void>;
  cancelColumn: (columnId: string) => void;
  cancelAll: () => void;
  promoteWinnerToChat: (columnId: string) => Promise<string | null>;
  reset: () => void;
}

const DEFAULT_ARENA_MODELS = ['claude-sonnet-4-6', 'gpt-5', 'MiniMax-M2.7'];
const activeControllers = new Map<string, AbortController>();

function createEmptyColumn(model: string): ArenaColumnState {
  return {
    id: `arena_${uuid().slice(0, 8)}`,
    model,
    status: 'idle',
    text: '',
    thinking: '',
    usage: null,
    durationMs: null,
    estimatedCostUsd: null,
    error: null,
  };
}

async function* streamDemoArenaResponse(
  model: string,
  prompt: string,
  signal: AbortSignal,
): AsyncIterable<AdapterEvent> {
  const reply = `### ${model} 方案对比回答\n\n针对问题「${prompt.slice(0, 80)}」，${model} 给出的核心思路：\n\n1. 先明确类型契约与可测试边界；\n2. 通过并行状态隔离避免竞态与闪烁；\n3. 结合成本与延迟指标挑选最优模型继续主会话。`;
  const step = 28;
  for (let i = 0; i < reply.length; i += step) {
    if (signal.aborted) return;
    yield { type: 'text_delta', text: reply.slice(i, i + step) };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  yield {
    type: 'usage',
    usage: {
      input_tokens: Math.max(96, Math.ceil(prompt.length / 2)),
      output_tokens: Math.max(72, Math.ceil(reply.length / 2)),
    },
  };
  yield { type: 'done', stopReason: 'end_turn' };
}

export const useArenaStore = create<ArenaState>((set, get) => ({
  prompt: '',
  columns: DEFAULT_ARENA_MODELS.map(createEmptyColumn),
  running: false,
  winnerColumnId: null,

  setPrompt: (prompt) => set({ prompt }),

  setModels: (models) =>
    set({
      columns: models.map(createEmptyColumn),
      winnerColumnId: null,
    }),

  addColumn: (model) =>
    set((s) => ({
      columns: [...s.columns, createEmptyColumn(model)],
    })),

  removeColumn: (columnId) => {
    activeControllers.get(columnId)?.abort();
    activeControllers.delete(columnId);
    set((s) => ({
      columns: s.columns.filter((c) => c.id !== columnId),
      winnerColumnId: s.winnerColumnId === columnId ? null : s.winnerColumnId,
    }));
  },

  setColumnModel: (columnId, model) =>
    set((s) => ({
      columns: s.columns.map((c) =>
        c.id === columnId ? { ...c, model, error: null } : c,
      ),
    })),

  cancelColumn: (columnId) => {
    const controller = activeControllers.get(columnId);
    controller?.abort();
    activeControllers.delete(columnId);
    set((s) => {
      const columns = s.columns.map((c) =>
        c.id === columnId && c.status === 'streaming'
          ? { ...c, status: 'aborted' as const }
          : c,
      );
      return {
        columns,
        running: columns.some((c) => c.status === 'streaming'),
      };
    });
  },

  cancelAll: () => {
    for (const controller of activeControllers.values()) {
      controller.abort();
    }
    activeControllers.clear();
    set((s) => ({
      running: false,
      columns: s.columns.map((c) =>
        c.status === 'streaming' ? { ...c, status: 'aborted' as const } : c,
      ),
    }));
  },

  runAll: async (rawPrompt, opts = {}) => {
    const prompt = rawPrompt.trim();
    if (!prompt) return;

    // 先终止上一轮残留流
    get().cancelAll();

    const columns = get().columns;
    if (columns.length === 0) return;

    set({
      prompt,
      running: true,
      winnerColumnId: null,
      columns: columns.map((col) => ({
        ...col,
        status: 'streaming',
        text: '',
        thinking: '',
        usage: null,
        durationMs: null,
        estimatedCostUsd: null,
        error: null,
      })),
    });

    const userHistory: ChatMessage[] = [
      {
        id: uuid(),
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        createdAt: now(),
      },
    ];
    const adapterMessages = buildAdapterMessages(userHistory, opts.system);

    const patchColumn = (
      columnId: string,
      updater: (col: ArenaColumnState) => ArenaColumnState,
    ) => {
      set((s) => ({
        columns: s.columns.map((col) => (col.id === columnId ? updater(col) : col)),
      }));
    };

    const tasks = columns.map(async (col) => {
      const startedAt = now();
      const controller = new AbortController();
      activeControllers.set(col.id, controller);
      let resolvedProvider: ProviderId | null = null;
      let resolvedRequestModel = col.model;

      try {
        const enabledStatic = filterEnabledStaticProviders(ALL_PROVIDER_IDS);
        let target: ResolvedRuntimeTarget | null = null;
        if (isCustomModelId(col.model) || isCustomProviderId(col.model)) {
          const customTarget = resolveRuntimeTarget(col.model, []);
          if (
            customTarget &&
            (customTarget.conversationModel === col.model ||
              customTarget.provider === col.model)
          ) {
            target = customTarget;
          }
        } else {
          const staticProvider = resolveStaticProviderOfModel(
            col.model,
            enabledStatic,
          );
          if (staticProvider) {
            target = resolveRuntimeTarget(col.model, new Set([staticProvider]));
          } else {
            // 裸模型 ID 未命中启用的内置平台时，在启用自定义 Provider 中精准匹配
            const candidate = resolveRuntimeTarget(col.model, []);
            if (candidate && candidate.requestModel === col.model) {
              target = candidate;
            }
          }
        }
        if (!target) {
          throw new Error(`模型不可用或所属服务商已禁用: ${col.model}`);
        }

        const provider = target.provider;
        const requestModel = target.requestModel;
        resolvedProvider = provider;
        resolvedRequestModel = requestModel;
        const apiKey = await getApiKey(provider);

        const thinking =
          opts.thinkingBudget && target.supportsThinking
            ? { budget_tokens: opts.thinkingBudget }
            : null;

        const useDemo = shouldUseBrowserFallback() && apiKey === BROWSER_DEMO_API_KEY;
        const stream = useDemo
          ? streamDemoArenaResponse(col.model, prompt, controller.signal)
          : selectAdapter(provider).stream(
              {
                model: requestModel,
                system: opts.system,
                messages: adapterMessages,
                tools: [],
                thinking,
                max_tokens: resolveMaxTokens(provider, thinking),
              },
              apiKey,
              controller.signal,
            );

        let usage: Usage | null = null;
        for await (const ev of stream) {
          if (controller.signal.aborted) break;
          switch (ev.type) {
            case 'text_delta':
              patchColumn(col.id, (c) => ({ ...c, text: c.text + ev.text }));
              break;
            case 'thinking_delta':
              patchColumn(col.id, (c) => ({ ...c, thinking: c.thinking + ev.thinking }));
              break;
            case 'usage':
              usage = { ...(usage ?? {}), ...ev.usage };
              break;
            case 'error':
              throw ev.error;
            case 'done':
              break;
          }
        }

        const durationMs = now() - startedAt;
        patchColumn(col.id, (c) => ({
          ...c,
          status: controller.signal.aborted ? 'aborted' : 'done',
          usage,
          durationMs,
          estimatedCostUsd: calculateMessageUsageCostUsd(col.model, usage),
        }));
      } catch (err) {
        const durationMs = now() - startedAt;
        const rawMessage = err instanceof Error ? err.message : String(err);
        const message = resolvedProvider
          ? formatProviderChatError(rawMessage, resolvedProvider, resolvedRequestModel)
          : rawMessage;
        patchColumn(col.id, (c) => ({
          ...c,
          status: controller.signal.aborted ? 'aborted' : 'error',
          durationMs,
          error: controller.signal.aborted ? null : message,
        }));
      } finally {
        activeControllers.delete(col.id);
      }
    });

    await Promise.allSettled(tasks);
    set({ running: false });
  },

  promoteWinnerToChat: async (columnId) => {
    const { prompt, columns } = get();
    const winner = columns.find((c) => c.id === columnId);
    if (!winner || !prompt.trim()) return null;

    const conv = await conversationApi.create({
      title: autoTitle(prompt, 24),
      model: winner.model,
      system_prompt: null,
      thinking_enabled: Boolean(winner.thinking),
      thinking_budget: null,
    });

    const userMsg: ChatMessage = {
      id: uuid(),
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      createdAt: now(),
    };

    const assistantBlocks: ContentBlock[] = [];
    if (winner.thinking) {
      assistantBlocks.push({ type: 'thinking', thinking: winner.thinking });
    }
    assistantBlocks.push({ type: 'text', text: winner.text });

    const assistantMsg: ChatMessage = {
      id: uuid(),
      parentId: userMsg.id,
      role: 'assistant',
      content: assistantBlocks,
      model: winner.model,
      usage: winner.usage,
      createdAt: now() + 1,
    };

    await messageApi.save({
      id: userMsg.id,
      conversation_id: conv.id,
      parent_id: null,
      role: 'user',
      content: JSON.stringify(userMsg.content),
      thinking: null,
      tool_calls: null,
      tool_results: null,
      model: null,
      usage: null,
    });

    await messageApi.save({
      id: assistantMsg.id,
      conversation_id: conv.id,
      parent_id: userMsg.id,
      role: 'assistant',
      content: JSON.stringify(assistantMsg.content),
      thinking: winner.thinking || null,
      tool_calls: null,
      tool_results: null,
      model: winner.model,
      usage: winner.usage ? JSON.stringify(winner.usage) : null,
    });

    useConversationsStore.getState().upsert(conv);
    useConversationsStore.getState().setCurrent(conv.id);
    useChatStore.getState().setConversation(conv.id, [userMsg, assistantMsg]);
    useWorkstationStore.getState().setActiveNavView('chat');
    set({ winnerColumnId: columnId });

    return conv.id;
  },

  reset: () => {
    get().cancelAll();
    set({
      prompt: '',
      columns: DEFAULT_ARENA_MODELS.map(createEmptyColumn),
      running: false,
      winnerColumnId: null,
    });
  },
}));

export function resetArenaStoreForTest(): void {
  for (const controller of activeControllers.values()) {
    controller.abort();
  }
  activeControllers.clear();
  useArenaStore.setState({
    prompt: '',
    columns: DEFAULT_ARENA_MODELS.map(createEmptyColumn),
    running: false,
    winnerColumnId: null,
  });
}
