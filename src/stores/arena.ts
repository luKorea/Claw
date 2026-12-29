import { create } from 'zustand';

import { inferModelModality } from '@/components/settings/providerCatalog';
import { BROWSER_DEMO_API_KEY } from '@/lib/browser-fallback';
import { resolveMaxTokens } from '@/lib/chat-engine';
import { conversationApi, messageApi } from '@/lib/db';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import {
  filterEnabledStaticProviders,
  formatProviderChatError,
  resolveRuntimeTarget,
  resolveStaticProviderOfModel,
  type ResolvedRuntimeTarget,
} from '@/lib/model-routing';
import { calculateMessageUsageCostUsd } from '@/lib/pricing';
import {
  buildAdapterMessages,
  mergeStreamUsage,
  selectAdapter,
  type AdapterEvent,
} from '@/lib/providers';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import { autoTitle, now, uuid } from '@/lib/utils';
import { useAgentsStore } from '@/stores/agents';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { listEnabledCustomProviders } from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import {
  ALL_PROVIDER_IDS,
  MODEL_REGISTRY,
  isCustomModelId,
  isCustomProviderId,
  makeCustomModelId,
  type ProviderId,
  type StaticProviderId,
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
  syncIdleColumnsWithAvailable: (availableModelIds: readonly string[]) => void;
  runAll: (prompt: string, opts?: ArenaRunOptions) => Promise<void>;
  retryColumn: (columnId: string) => Promise<void>;
  cancelColumn: (columnId: string) => void;
  cancelAll: () => void;
  promoteWinnerToChat: (columnId: string) => Promise<string | null>;
  reset: () => void;
}

const DEFAULT_ARENA_MODELS = ['claude-sonnet-4-6', 'gpt-5', 'MiniMax-M2.7'];

interface ActiveColumnHandle {
  controller: AbortController;
  runToken: number;
}

const activeControllers = new Map<string, ActiveColumnHandle>();
const latestColumnToken = new Map<string, number>();
let globalRunSeq = 0;
let lastRunOptions: ArenaRunOptions = {};

function nextRunToken(): number {
  globalRunSeq += 1;
  return globalRunSeq;
}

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

function collectStoreAvailableChatModels(): string[] {
  const settings = useSettingsStore.getState();
  const disabledSet = new Set(settings.disabledProviders);
  const keys = useProviderKeysStore.getState().keys;
  const result: string[] = [];
  const seen = new Set<string>();

  for (const provider of ALL_PROVIDER_IDS) {
    if (!keys[provider]?.configured || disabledSet.has(provider)) continue;
    const hidden = new Set(settings.providerHiddenModels[provider] ?? []);
    for (const model of MODEL_REGISTRY[provider]) {
      if (hidden.has(model.id) || seen.has(model.id)) continue;
      seen.add(model.id);
      result.push(model.id);
    }
  }

  for (const provider of listEnabledCustomProviders()) {
    const hidden = new Set(settings.providerHiddenModels[provider.id] ?? []);
    const extra = settings.providerCustomModels[provider.id] ?? [];
    for (const rawId of [...provider.modelIds, ...extra]) {
      if (inferModelModality(rawId) !== 'chat') continue;
      const fullId = makeCustomModelId(provider.id, rawId);
      if (hidden.has(rawId) || hidden.has(fullId) || seen.has(fullId)) continue;
      seen.add(fullId);
      result.push(fullId);
    }
  }

  return result;
}

function pickInitialArenaModels(): string[] {
  const available = collectStoreAvailableChatModels();
  if (available.length === 0) return [...DEFAULT_ARENA_MODELS];
  const availableSet = new Set(available);
  const keptDefaults = DEFAULT_ARENA_MODELS.filter((m) => availableSet.has(m));
  if (keptDefaults.length === DEFAULT_ARENA_MODELS.length) {
    return keptDefaults;
  }
  const picked: string[] = [...keptDefaults];
  for (const id of available) {
    if (picked.length >= 3) break;
    if (!picked.includes(id)) picked.push(id);
  }
  return picked.length >= 2 ? picked : available.slice(0, Math.max(1, Math.min(3, available.length)));
}

async function* streamDemoArenaResponse(
  model: string,
  prompt: string,
  signal: AbortSignal,
  thinkingEnabled: boolean,
): AsyncIterable<AdapterEvent> {
  let thinkingLength = 0;
  if (thinkingEnabled) {
    const thinking = [
      `正在拆解任务「${prompt.slice(0, 60)}」，先评估 ${model} 的核心边界与工程取舍：`,
      '1. 确认类型契约、异常边界与并发状态隔离方案；',
      '2. 对比延迟、吞吐与可维护性后收敛最终结构化结论。',
    ].join('\n');
    thinkingLength = thinking.length;
    const thinkStep = 22;
    for (let i = 0; i < thinking.length; i += thinkStep) {
      if (signal.aborted) return;
      yield { type: 'thinking_delta', thinking: thinking.slice(i, i + thinkStep) };
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
  }

  const reply = `### ${model} 方案对比回答\n\n针对问题「${prompt.slice(0, 80)}」，${model} 给出的核心思路：\n\n1. 先明确类型契约与可测试边界；\n2. 通过并行状态隔离避免竞态与闪烁；\n3. 结合成本与延迟指标挑选最优模型继续主会话。`;
  const step = 28;
  for (let i = 0; i < reply.length; i += step) {
    if (signal.aborted) return;
    yield { type: 'text_delta', text: reply.slice(i, i + step) };
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const reasoningTokens = thinkingEnabled
    ? Math.max(48, Math.ceil(thinkingLength / 2))
    : undefined;
  yield {
    type: 'usage',
    usage: {
      input_tokens: Math.max(96, Math.ceil(prompt.length / 2)),
      output_tokens: Math.max(72, Math.ceil(reply.length / 2)) + (reasoningTokens ?? 0),
      ...(reasoningTokens !== undefined ? { reasoning_tokens: reasoningTokens } : {}),
    },
  };
  yield { type: 'done', stopReason: 'end_turn' };
}

async function resolveConfiguredStaticProvidersSafe(): Promise<StaticProviderId[]> {
  try {
    const listed = await listConfiguredProviders();
    if (listed.length > 0) return listed;
  } catch {
    // fallback to cached key states below
  }
  const keys = useProviderKeysStore.getState().keys;
  return ALL_PROVIDER_IDS.filter((p) => keys[p]?.configured);
}

function resolveArenaColumnTarget(
  modelId: string,
  enabledStatic: ReadonlySet<StaticProviderId>,
): ResolvedRuntimeTarget | null {
  if (isCustomModelId(modelId) || isCustomProviderId(modelId)) {
    const customTarget = resolveRuntimeTarget(modelId, []);
    if (
      customTarget &&
      (customTarget.conversationModel === modelId || customTarget.provider === modelId)
    ) {
      return customTarget;
    }
    return null;
  }

  const staticProvider = resolveStaticProviderOfModel(modelId, enabledStatic);
  if (staticProvider) {
    return resolveRuntimeTarget(modelId, new Set([staticProvider]));
  }

  // 裸模型 ID 未命中已配置且启用的内置平台时，在已启用的自定义 Provider 中精准匹配
  const candidate = resolveRuntimeTarget(modelId, []);
  if (candidate && candidate.requestModel === modelId) {
    return candidate;
  }

  return null;
}

export const useArenaStore = create<ArenaState>((set, get) => {
  const patchColumnIfCurrent = (
    columnId: string,
    runToken: number,
    updater: (col: ArenaColumnState) => ArenaColumnState,
  ) => {
    if (latestColumnToken.get(columnId) !== runToken) return;
    set((s) => {
      const nextColumns = s.columns.map((col) =>
        col.id === columnId ? updater(col) : col,
      );
      return {
        columns: nextColumns,
        running: nextColumns.some((col) => col.status === 'streaming'),
      };
    });
  };

  const executeSingleColumn = async (
    col: ArenaColumnState,
    prompt: string,
    opts: ArenaRunOptions,
    enabledStatic: ReadonlySet<StaticProviderId>,
    runToken: number,
  ) => {
    const startedAt = now();
    const controller = new AbortController();
    latestColumnToken.set(col.id, runToken);
    activeControllers.set(col.id, { controller, runToken });

    let resolvedProvider: ProviderId | null = null;
    let resolvedRequestModel = col.model;

    const userHistory: ChatMessage[] = [
      {
        id: uuid(),
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        createdAt: now(),
      },
    ];
    const adapterMessages = buildAdapterMessages(userHistory, opts.system);

    try {
      const target = resolveArenaColumnTarget(col.model, enabledStatic);
      if (!target) {
        throw new Error(`模型不可用、未配置 Key 或所属服务商已禁用: ${col.model}`);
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
      const demoThinkingEnabled = Boolean(
        thinking || (opts.thinkingBudget !== null && opts.thinkingBudget !== undefined && opts.thinkingBudget > 0),
      );
      const stream = useDemo
        ? streamDemoArenaResponse(col.model, prompt, controller.signal, demoThinkingEnabled)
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
        if (controller.signal.aborted || latestColumnToken.get(col.id) !== runToken) {
          break;
        }
        switch (ev.type) {
          case 'text_delta':
            patchColumnIfCurrent(col.id, runToken, (c) => ({
              ...c,
              text: c.text + ev.text,
            }));
            break;
          case 'thinking_delta':
            patchColumnIfCurrent(col.id, runToken, (c) => ({
              ...c,
              thinking: c.thinking + ev.thinking,
            }));
            break;
          case 'usage':
            usage = mergeStreamUsage(usage, ev.usage);
            break;
          case 'error':
            throw ev.error;
          case 'done':
            break;
        }
      }

      const durationMs = now() - startedAt;
      patchColumnIfCurrent(col.id, runToken, (c) => ({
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
      patchColumnIfCurrent(col.id, runToken, (c) => ({
        ...c,
        status: controller.signal.aborted ? 'aborted' : 'error',
        durationMs,
        error: controller.signal.aborted ? null : message,
      }));
    } finally {
      const currentHandle = activeControllers.get(col.id);
      if (currentHandle?.runToken === runToken) {
        activeControllers.delete(col.id);
      }
      set((s) => ({
        running: s.columns.some((c) => c.status === 'streaming'),
      }));
    }
  };

  return {
    prompt: '',
    columns: pickInitialArenaModels().map(createEmptyColumn),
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
      activeControllers.get(columnId)?.controller.abort();
      activeControllers.delete(columnId);
      latestColumnToken.delete(columnId);
      set((s) => {
        const columns = s.columns.filter((c) => c.id !== columnId);
        return {
          columns,
          running: columns.some((c) => c.status === 'streaming'),
          winnerColumnId: s.winnerColumnId === columnId ? null : s.winnerColumnId,
        };
      });
    },

    setColumnModel: (columnId, model) =>
      set((s) => ({
        columns: s.columns.map((c) =>
          c.id === columnId ? { ...c, model, error: null } : c,
        ),
      })),

    syncIdleColumnsWithAvailable: (availableModelIds) => {
      if (availableModelIds.length === 0) return;
      const state = get();
      const allIdleEmpty = state.columns.every(
        (c) => c.status === 'idle' && !c.text && !c.thinking && !c.error,
      );
      if (!allIdleEmpty || state.running) return;

      const availableSet = new Set(availableModelIds);
      const allAlreadyAvailable = state.columns.every((c) => availableSet.has(c.model));
      if (allAlreadyAvailable) return;

      const targetCount = Math.min(Math.max(state.columns.length, 2), 3, availableModelIds.length);
      const nextModels: string[] = [];
      for (const col of state.columns) {
        if (availableSet.has(col.model) && !nextModels.includes(col.model)) {
          nextModels.push(col.model);
        }
      }
      for (const id of availableModelIds) {
        if (nextModels.length >= targetCount) break;
        if (!nextModels.includes(id)) nextModels.push(id);
      }
      if (nextModels.length > 0) {
        set({
          columns: nextModels.map(createEmptyColumn),
          winnerColumnId: null,
        });
      }
    },

    cancelColumn: (columnId) => {
      const handle = activeControllers.get(columnId);
      handle?.controller.abort();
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
      for (const handle of activeControllers.values()) {
        handle.controller.abort();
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

      // 终止上一轮残留流
      get().cancelAll();

      const columns = get().columns;
      if (columns.length === 0) return;

      lastRunOptions = { ...opts };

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

      const configuredStatic = await resolveConfiguredStaticProvidersSafe();
      const enabledStatic = filterEnabledStaticProviders(configuredStatic);

      const tasks = columns.map((col) =>
        executeSingleColumn(col, prompt, opts, enabledStatic, nextRunToken()),
      );

      await Promise.allSettled(tasks);
    },

    retryColumn: async (columnId) => {
      const state = get();
      const prompt = state.prompt.trim();
      const targetCol = state.columns.find((c) => c.id === columnId);
      if (!prompt || !targetCol) return;

      // 仅中止该列可能残存的请求
      activeControllers.get(columnId)?.controller.abort();
      activeControllers.delete(columnId);

      const runToken = nextRunToken();
      latestColumnToken.set(columnId, runToken);

      set((s) => ({
        running: true,
        winnerColumnId: s.winnerColumnId === columnId ? null : s.winnerColumnId,
        columns: s.columns.map((c) =>
          c.id === columnId
            ? {
                ...c,
                status: 'streaming',
                text: '',
                thinking: '',
                usage: null,
                durationMs: null,
                estimatedCostUsd: null,
                error: null,
              }
            : c,
        ),
      }));

      const configuredStatic = await resolveConfiguredStaticProvidersSafe();
      const enabledStatic = filterEnabledStaticProviders(configuredStatic);
      await executeSingleColumn(targetCol, prompt, lastRunOptions, enabledStatic, runToken);
    },

    promoteWinnerToChat: async (columnId) => {
      const { prompt, columns } = get();
      const winner = columns.find((c) => c.id === columnId);
      if (!winner || !prompt.trim() || !winner.text.trim()) return null;

      const wsState = useWorkspacesStore.getState();
      const activeWorkspaceId = wsState.activeWorkspaceId;
      const activeWorkspace =
        wsState.workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
      const activeProfileId = useAgentsStore.getState().activeProfileId;
      const settings = useSettingsStore.getState();

      const conv = await conversationApi.create({
        title: autoTitle(prompt, 24),
        model: winner.model,
        system_prompt: null,
        thinking_enabled: Boolean(winner.thinking),
        thinking_budget: winner.thinking ? settings.defaultThinkingBudget : null,
        workspace_id: activeWorkspaceId ?? null,
        agent_profile_id: activeProfileId ?? null,
        approval_mode: activeWorkspace?.approvalMode ?? settings.defaultApprovalMode,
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
      latestColumnToken.clear();
      lastRunOptions = {};
      set({
        prompt: '',
        columns: pickInitialArenaModels().map(createEmptyColumn),
        running: false,
        winnerColumnId: null,
      });
    },
  };
});

export function resetArenaStoreForTest(): void {
  for (const handle of activeControllers.values()) {
    handle.controller.abort();
  }
  activeControllers.clear();
  latestColumnToken.clear();
  lastRunOptions = {};
  useArenaStore.setState({
    prompt: '',
    columns: DEFAULT_ARENA_MODELS.map(createEmptyColumn),
    running: false,
    winnerColumnId: null,
  });
}
