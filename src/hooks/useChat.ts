/**
 * useChat hook (Claw 2.0)
 *
 * 业务层负责"上下文装配 + 事件订阅 + 副作用分发 + 分支管理"：
 * - 自动注入激活工作区规则（AGENTS.md / CLAUDE.md / .cursorrules）、长期记忆、已选 SKILL.md 与 `@` 引用上下文
 * - 完整支持图片/文档多模态附件、审批门禁、跨 Provider 子代理进度、Artifacts 自动抽取与完整 tool_results 原子持久化
 * - 单调 runToken 并发锁 + 按会话隔离流式 UI 写入 + `/compact` 优先 quickModel + 智能自动命名
 */

import { useCallback } from 'react';

import { useAgentsStore, getAgentProfileById } from '@/stores/agents';
import { useApprovalsStore } from '@/stores/approvals';
import { useArtifactsStore } from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useKnowledgeStore } from '@/stores/knowledge';
import { getActiveMemories, useMemoriesStore } from '@/stores/memories';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useToolsStore } from '@/stores/tools';
import { useWorkspacesStore } from '@/stores/workspaces';
import { detectArtifactsFromMarkdown } from '@/lib/artifacts';
import { BROWSER_DEMO_API_KEY } from '@/lib/browser-fallback';
import {
  runChatTurn,
  resolveMaxTokens,
  serializeAssistantContent,
  type EngineEvent,
} from '@/lib/chat-engine';
import {
  buildCompactionPrompt,
  createCompactedHistoryMessage,
} from '@/lib/compaction';
import { conversationApi, messageApi } from '@/lib/db';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import { listMcpTools } from '@/lib/mcp';
import {
  formatProviderChatError,
  resolveRuntimeTarget,
  type ResolvedRuntimeTarget,
} from '@/lib/model-routing';
import { selectAdapter } from '@/lib/providers';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import { filterEnabled } from '@/lib/tools/builtin';
import { mergeToolDefinitions } from '@/lib/tools/executor';
import { autoTitle, now, uuid } from '@/lib/utils';
import type { ProviderId } from '@/types/providers';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { ToolDefinition } from '@/types/tool';
import type {
  ApprovalMode,
  Attachment,
  ContextMention,
} from '@/types/workstation';

export interface SendOptions {
  text: string;
  model?: string;
  system?: string | null;
  thinkingEnabled?: boolean;
  thinkingBudget?: number;
  attachments?: Attachment[];
  mentions?: ContextMention[];
  workspaceId?: string | null;
  agentProfileId?: string | null;
  approvalMode?: ApprovalMode;
  maxRounds?: number;
  /** 指定新用户消息的父消息 id（用于分支对话与 editAndFork） */
  parentId?: string | null;
}

export interface ResolveChatToolsOptions {
  allowedBuiltins?: readonly string[];
  allowedMcpServerIds?: readonly string[];
}

interface ToolResult {
  tool_use_id: string;
  content: string;
  is_error: boolean;
}

interface LiveTurnSnapshot {
  messageId: string;
  parentId: string | null;
  blocks: ContentBlock[];
  usage: Usage | null;
}

const DEFAULT_CONVERSATION_TITLES = new Set(['', '新会话', '新对话', 'New Chat']);

let activeAbortController: AbortController | null = null;
let activeSending = false;
let activeRunToken = 0;

/** 按 messageId 串行的消息持久化队列，避免并发写覆盖与丢 tool_results */
const messagePersistQueues = new Map<string, Promise<void>>();

export function enqueueMessagePersist(
  messageId: string,
  task: () => Promise<void>,
): Promise<void> {
  const prev = messagePersistQueues.get(messageId) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(task)
    .catch((err) => {
      console.warn(`[useChat] persist message ${messageId} failed:`, err);
    });

  const wrapped = next.finally(() => {
    if (messagePersistQueues.get(messageId) === wrapped) {
      messagePersistQueues.delete(messageId);
    }
  });
  messagePersistQueues.set(messageId, wrapped);
  return wrapped;
}

function isDefaultConversationTitle(title: string | null | undefined): boolean {
  return DEFAULT_CONVERSATION_TITLES.has((title ?? '').trim());
}

function acquireSendLock(): number {
  if (activeSending) {
    throw new Error('正在处理上一条消息，请稍候');
  }
  activeSending = true;
  activeRunToken += 1;
  return activeRunToken;
}

function releaseSendLock(token: number, controller?: AbortController | null): void {
  if (activeRunToken !== token) return;
  activeSending = false;
  if (!controller || activeAbortController === controller) {
    activeAbortController = null;
  }
  useChatStore.getState().setStreaming(false);
}

/** 计算本轮聊天可暴露给模型的工具列表（支持按 AgentProfile 收窄，并对 web_fetch 实施双重门禁）。 */
export async function resolveChatTools(
  disabledBuiltins: readonly string[],
  options?: ResolveChatToolsOptions,
): Promise<ToolDefinition[]> {
  const effectiveDisabled = useSettingsStore.getState().webFetchEnabled
    ? disabledBuiltins
    : Array.from(new Set([...disabledBuiltins, 'web_fetch']));

  let builtinTools = filterEnabled(effectiveDisabled);
  if (options?.allowedBuiltins && options.allowedBuiltins.length > 0) {
    const allowed = new Set(options.allowedBuiltins);
    builtinTools = builtinTools.filter((tool) => allowed.has(tool.name));
  }
  let mcpTools = await listMcpTools();
  if (options?.allowedMcpServerIds && options.allowedMcpServerIds.length > 0) {
    const allowedServers = new Set(options.allowedMcpServerIds);
    mcpTools = mcpTools.filter((tool) => allowedServers.has(tool.serverId));
  }
  return mergeToolDefinitions(builtinTools, mcpTools);
}

/** 将文本、多模态图片附件与文本抽取附件拼装成用户消息 `ContentBlock[]`。 */
export function buildUserContentBlocks(
  text: string,
  attachments?: readonly Attachment[],
  mentions?: readonly ContextMention[],
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const contextParts: string[] = [];

  if (mentions && mentions.length > 0) {
    for (const mention of mentions) {
      if (mention.content?.trim()) {
        contextParts.push(
          `<context type="${mention.type}" label="${mention.label}" source="${mention.value}">\n${mention.content.trim()}\n</context>`,
        );
      } else {
        contextParts.push(
          `<context type="${mention.type}" label="${mention.label}" source="${mention.value}" />`,
        );
      }
    }
  }

  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      if (att.kind === 'image' && att.dataUrl) {
        blocks.push({
          type: 'image',
          mime_type: att.mimeType || 'image/png',
          data_url: att.dataUrl,
          name: att.name,
        });
      } else if (att.extractedText?.trim()) {
        contextParts.push(
          `<attachment name="${att.name}" mime="${att.mimeType}">\n${att.extractedText.trim()}\n</attachment>`,
        );
      }
    }
  }

  const combinedText =
    contextParts.length > 0
      ? `${contextParts.join('\n\n')}\n\n${text}`
      : text;

  blocks.push({ type: 'text', text: combinedText });
  return blocks;
}

/** 组装包含基础提示词、工作区规则、长期记忆与选中 SKILL.md 的完整 system prompt。 */
export async function composeWorkstationSystemPrompt(params: {
  baseSystem?: string | null;
  workspaceId?: string | null;
  agentProfileId?: string | null;
}): Promise<string | undefined> {
  const sections: string[] = [];
  const profile = getAgentProfileById(params.agentProfileId);
  const base = params.baseSystem?.trim() || profile?.systemPrompt?.trim();
  if (base) sections.push(base);

  // 1. 激活工作区规则（AGENTS.md / CLAUDE.md / .cursorrules）
  const wsState = useWorkspacesStore.getState();
  const activeContext =
    wsState.activeContext &&
    (!params.workspaceId || wsState.activeContext.workspace.id === params.workspaceId)
      ? wsState.activeContext
      : null;

  if (activeContext) {
    const ws = activeContext.workspace;
    const branchInfo = activeContext.gitStatus.isRepo
      ? `Git branch: ${activeContext.gitStatus.branch ?? 'HEAD'} (${activeContext.gitStatus.dirtyCount} dirty)`
      : 'Non-git directory';
    sections.push(
      `## Active Workspace\nName: ${ws.name}\nRoot: ${ws.rootPath}\n${branchInfo}`,
    );
    for (const rule of activeContext.rulesFiles) {
      if (rule.content.trim()) {
        sections.push(`## Workspace Rules (${rule.name})\n${rule.content.trim()}`);
      }
    }
  }

  // 2. 已启用的长期记忆（全局 + 当前工作区，置顶优先）
  const memories = getActiveMemories(params.workspaceId);
  if (memories.length > 0) {
    const lines = memories.map((m) => `- [${m.category}/${m.scope}] ${m.content}`);
    sections.push(`## Long-Term Memory\n${lines.join('\n')}`);
  }

  // 3. 选中的原生 SKILL.md（合并全局选择与 AgentProfile 绑定）
  const skillsState = useSkillsStore.getState();
  const wantedSkillNames = new Set<string>([
    ...skillsState.selectedSkillNames,
    ...(profile?.skillNames ?? []),
  ]);
  if (wantedSkillNames.size > 0 && skillsState.skills.length > 0) {
    const skillBlocks: string[] = [];
    for (const skill of skillsState.skills) {
      if (!wantedSkillNames.has(skill.name)) continue;
      try {
        const body = await skillsState.readSkill(skill.path);
        if (body.trim()) {
          skillBlocks.push(`### Skill: ${skill.name}\n${body.trim()}`);
        }
      } catch {
        // 单个 skill 读取失败不阻断发送
      }
    }
    if (skillBlocks.length > 0) {
      sections.push(`## Active Skills\n${skillBlocks.join('\n\n')}`);
    }
  }

  return sections.length > 0 ? sections.join('\n\n') : undefined;
}

/** 中断当前正在进行的聊天流。可从输入区、侧边栏等任意 UI 入口调用。 */
export function cancelActiveChatStream(): void {
  const controller = activeAbortController;
  activeAbortController = null;
  activeRunToken += 1;
  activeSending = false;
  controller?.abort();
  useApprovalsStore.getState().denyAllPending();
  useChatStore.getState().setStreaming(false);
}

interface ResolvedRuntimeModel extends ResolvedRuntimeTarget {
  apiKey: string;
}

async function resolveRuntimeModel(preferredModel: string): Promise<ResolvedRuntimeModel> {
  const configuredProviders = await listConfiguredProviders();
  const target = resolveRuntimeTarget(preferredModel, configuredProviders);
  if (!target) {
    throw new Error('请先配置至少一个可用的 Provider API Key');
  }

  try {
    const apiKey = await getApiKey(target.provider);
    return {
      ...target,
      apiKey,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    throw new Error(
      formatProviderChatError(raw, target.provider, target.requestModel),
    );
  }
}

function extractTextFromBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

function sanitizeGeneratedTitle(raw: string): string {
  const firstLine = raw.trim().split(/\r?\n/)[0] ?? '';
  const cleaned = firstLine
    .replace(/^(?:标题|Title)\s*[:：]\s*/i, '')
    .replace(/^["'“”《》【】[\]`#*\-\s]+/, '')
    .replace(/["'“”《》【】[\]`。！!？?.,，\s]+$/, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 20 ? cleaned.slice(0, 20).trim() : cleaned;
}

/**
 * 异步使用 `quickModel || convModel` 为首轮对话生成 6–14 字精炼标题并更新 SQLite & Store。
 * 若用户在此期间已手动改名、模型不可用或处于演示模式则静默跳过，绝不干扰主对话流。
 */
export async function generateSmartConversationTitle(params: {
  conversationId: string;
  expectedTitle: string;
  userText: string;
  assistantText?: string;
  preferredModel: string;
}): Promise<string | null> {
  if (!params.userText.trim()) return null;

  try {
    const runtime = await resolveRuntimeModel(params.preferredModel);
    if (shouldUseBrowserFallback() && runtime.apiKey === BROWSER_DEMO_API_KEY) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const snippetUser = params.userText.trim().slice(0, 400);
    const snippetAssistant = (params.assistantText ?? '').trim().slice(0, 300);
    const prompt = snippetAssistant
      ? `用户消息：${snippetUser}\n助手回复摘要：${snippetAssistant}`
      : `用户消息：${snippetUser}`;

    let rawTitle = '';
    try {
      const adapter = selectAdapter(runtime.provider);
      const stream = adapter.stream(
        {
          model: runtime.requestModel,
          system:
            '请为以下对话起一个精炼中文短标题（6-14个字，若原文为英文则用3-6个英文词）。直接输出标题本身，不要引号、书名号、标点符号或任何前缀解释。',
          messages: [{ role: 'user', content: prompt }],
          tools: [],
          thinking: null,
          max_tokens: 64,
        },
        runtime.apiKey,
        controller.signal,
      );
      for await (const ev of stream) {
        if (ev.type === 'text_delta') rawTitle += ev.text;
        if (ev.type === 'error') return null;
      }
    } finally {
      clearTimeout(timer);
    }

    const smartTitle = sanitizeGeneratedTitle(rawTitle);
    if (!smartTitle || smartTitle === params.expectedTitle) return null;

    // 若用户在异步生成期间已手动重命名，则尊重用户修改
    const latestConv = useConversationsStore
      .getState()
      .list.find((c) => c.id === params.conversationId);
    if (!latestConv || latestConv.title !== params.expectedTitle) {
      return null;
    }

    await conversationApi.update({ id: params.conversationId, title: smartTitle });
    useConversationsStore
      .getState()
      .patchLocal(params.conversationId, { title: smartTitle });
    return smartTitle;
  } catch {
    return null;
  }
}

function appendDeltaToBlocks(blocks: ContentBlock[], ev: EngineEvent): void {
  switch (ev.type) {
    case 'text_delta': {
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'text') {
        last.text += ev.text;
      } else {
        blocks.push({ type: 'text', text: ev.text });
      }
      return;
    }
    case 'thinking_delta': {
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'thinking') {
        last.thinking += ev.thinking;
      } else {
        blocks.push({ type: 'thinking', thinking: ev.thinking });
      }
      return;
    }
    case 'thinking_signature_delta': {
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'thinking') {
        last.signature = (last.signature ?? '') + ev.signature;
      } else {
        blocks.push({ type: 'thinking', thinking: '', signature: ev.signature });
      }
      return;
    }
    case 'redacted_thinking': {
      blocks.push({ type: 'redacted_thinking', data: ev.data });
      return;
    }
    case 'tool_use_start': {
      blocks.push({ type: 'tool_use', id: ev.id, name: ev.name, input: {} });
      return;
    }
    case 'tool_use_end': {
      const tu = blocks.find(
        (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
          b.type === 'tool_use' && b.id === ev.id,
      );
      if (tu) tu.input = ev.input;
      return;
    }
    default:
      return;
  }
}

export function useChat() {
  const isStreaming = useChatStore((s) => s.isStreaming);
  const error = useChatStore((s) => s.error);

  const cancel = useCallback(() => cancelActiveChatStream(), []);

  /** 执行 `/compact` 对话压缩：优先使用 `quickModel`，总结当前分支历史并开启干净接续点 */
  const compactConversation = useCallback(async (focusInstruction?: string) => {
    const chatState = useChatStore.getState();
    const convId = chatState.conversationId;
    const currentMessages = chatState.messages;
    if (!convId || currentMessages.length === 0) return;

    const myToken = acquireSendLock();
    let controller: AbortController | null = null;
    let runtime: ResolvedRuntimeModel | null = null;

    try {
      const conv =
        useConversationsStore.getState().list.find((c) => c.id === convId) ?? null;
      const settings = useSettingsStore.getState();
      const preferredCompactModel =
        settings.quickModel.trim() || conv?.model || settings.defaultModel;
      runtime = await resolveRuntimeModel(preferredCompactModel);

      chatState.setStreaming(true);
      chatState.setError(null);
      controller = new AbortController();
      activeAbortController = controller;

      const prompt = buildCompactionPrompt(currentMessages, focusInstruction);
      const summaryHistory: ChatMessage[] = [
        {
          id: uuid(),
          role: 'user',
          content: [{ type: 'text', text: prompt }],
          createdAt: now(),
        },
      ];
      let summaryText = '';
      const gen = runChatTurn({
        provider: runtime.provider,
        apiKey: runtime.apiKey,
        model: runtime.requestModel,
        system: '你是一个精确的技术上下文压缩器，只提炼事实与工程状态，不发散。',
        thinking: null,
        maxTokens: 4096,
        tools: [],
        maxRounds: 1,
        history: () => summaryHistory,
        nextAssistantId: () => uuid(),
        signal: controller.signal,
      });

      for await (const ev of gen) {
        if (ev.type === 'text_delta') summaryText += ev.text;
        if (ev.type === 'error') {
          throw new Error(
            formatProviderChatError(ev.message, runtime.provider, runtime.requestModel),
          );
        }
      }

      if (!summaryText.trim()) return;
      const compactedMsg = createCompactedHistoryMessage(
        summaryText,
        currentMessages.length,
      );
      compactedMsg.model = runtime.conversationModel;

      await messageApi.save({
        id: compactedMsg.id,
        conversation_id: convId,
        parent_id: null,
        role: 'assistant',
        content: JSON.stringify(compactedMsg.content),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        model: runtime.conversationModel,
        usage: null,
      });

      if (useChatStore.getState().conversationId === convId) {
        useChatStore.getState().appendMessage(compactedMsg);
        useChatStore.getState().switchBranch(compactedMsg.id);
      }
    } catch (err) {
      if (!controller?.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        useChatStore
          .getState()
          .setError(
            runtime
              ? formatProviderChatError(msg, runtime.provider, runtime.requestModel)
              : msg,
          );
      }
      throw err;
    } finally {
      releaseSendLock(myToken, controller);
    }
  }, []);

  /** 核心执行助手轮次（供 send / editAndFork / regenerate 复用） */
  const runAssistantCycle = useCallback(
    async (params: {
      runToken: number;
      conversationId: string;
      conversationModel: string;
      requestModel: string;
      provider: ProviderId;
      apiKey: string;
      system?: string;
      thinking: { budget_tokens: number } | null;
      workspaceId?: string | null;
      workspaceRoot?: string;
      agentProfileId?: string | null;
      approvalMode: ApprovalMode;
      maxRounds?: number;
      parentMessageId: string | null;
      /** 显式历史切片（供 regenerate / 跨会话隔离使用，绝不篡改 store 派生数组） */
      baseHistory: ChatMessage[];
    }): Promise<{ finalAssistantText: string; succeeded: boolean }> => {
      const profile = getAgentProfileById(params.agentProfileId);
      const kbIds = Array.from(
        new Set([
          ...useKnowledgeStore.getState().selectedKbIds,
          ...(profile?.kbIds ?? []),
        ]),
      );

      const enabledTools = await resolveChatTools(useToolsStore.getState().disabled, {
        allowedBuiltins: profile?.enabledTools,
        allowedMcpServerIds: profile?.mcpServerIds,
      });

      const controller = new AbortController();
      activeAbortController = controller;

      let lastAssistantId: string | null = null;
      let currentParentId: string | null = params.parentMessageId;
      const turnSnapshots = new Map<string, LiveTurnSnapshot>();
      const generatedTurns: ChatMessage[] = [];
      let succeeded = true;

      const persistSnapshot = (snapshot: LiveTurnSnapshot) => {
        const blocksCopy = snapshot.blocks.map((b) => ({ ...b }));
        const usageCopy = snapshot.usage ? { ...snapshot.usage } : null;
        const { content, thinking: t, toolCalls, toolResults } =
          serializeAssistantContent(blocksCopy);

        void enqueueMessagePersist(snapshot.messageId, async () => {
          await messageApi.save({
            id: snapshot.messageId,
            conversation_id: params.conversationId,
            parent_id: snapshot.parentId,
            role: 'assistant',
            content,
            thinking: t,
            tool_calls: toolCalls,
            tool_results: toolResults,
            model: params.conversationModel,
            usage: usageCopy ? JSON.stringify(usageCopy) : null,
          });
        });
      };

      try {
        const gen = runChatTurn({
          provider: params.provider,
          apiKey: params.apiKey,
          model: params.requestModel,
          system: params.system,
          thinking: params.thinking,
          maxTokens: resolveMaxTokens(params.provider, params.thinking),
          tools: enabledTools,
          maxRounds: params.maxRounds,
          approvalMode: params.approvalMode,
          sessionAllowedTools: new Set(useApprovalsStore.getState().sessionAllowedTools),
          onSessionAllowTool: (toolName) =>
            useApprovalsStore.getState().allowToolForSession(toolName),
          requestApproval: (req) => useApprovalsStore.getState().requestApproval(req),
          resolveSubagentTarget: async (subModelId) => {
            const resolved = await resolveRuntimeModel(subModelId);
            return {
              provider: resolved.provider,
              requestModel: resolved.requestModel,
              apiKey: resolved.apiKey,
              supportsThinking: resolved.supportsThinking,
            };
          },
          workspaceRoot: params.workspaceRoot,
          workspaceId: params.workspaceId ?? undefined,
          conversationId: params.conversationId,
          kbIds,
          existingArtifacts: () =>
            useArtifactsStore.getState().getConversationArtifacts(params.conversationId),
          onArtifactCreated: (artifact) => {
            useArtifactsStore.getState().upsertLocal(artifact);
          },
          onCheckpointCreated: (checkpointId, filePath, diffText) => {
            useCheckpointsStore.getState().addLocalCheckpoint({
              id: checkpointId,
              conversationId: params.conversationId,
              messageId: lastAssistantId,
              toolUseId: null,
              filePath,
              diffText,
              existedBefore: true,
              reverted: false,
              createdAt: now(),
            });
          },
          onMemorySaved: (entry) => {
            useMemoriesStore.getState().upsertLocal(entry);
          },
          onShellStarted: (runId, command, cwd) => {
            useApprovalsStore.getState().startShellRun(runId, command, cwd);
          },
          onShellFinished: (result) => {
            useApprovalsStore.getState().finishShellRun(result);
          },
          history: () => [...params.baseHistory, ...generatedTurns],
          nextAssistantId: () => uuid(),
          signal: controller.signal,
        });

        for await (const ev of gen) {
          if (ev.type === 'turn_start') {
            lastAssistantId = ev.messageId;
            const snapshot: LiveTurnSnapshot = {
              messageId: ev.messageId,
              parentId: currentParentId,
              blocks: [],
              usage: null,
            };
            turnSnapshots.set(ev.messageId, snapshot);
            generatedTurns.push({
              id: ev.messageId,
              parentId: currentParentId,
              role: 'assistant',
              content: snapshot.blocks,
              model: params.conversationModel,
              createdAt: now(),
            });
          } else if (
            ev.type === 'text_delta' ||
            ev.type === 'thinking_delta' ||
            ev.type === 'thinking_signature_delta' ||
            ev.type === 'redacted_thinking' ||
            ev.type === 'tool_use_start' ||
            ev.type === 'tool_use_end'
          ) {
            const snap = turnSnapshots.get(ev.messageId);
            if (snap) appendDeltaToBlocks(snap.blocks, ev);
          } else if (ev.type === 'turn_done') {
            const snap = turnSnapshots.get(ev.messageId);
            if (snap) snap.usage = ev.usage;
          } else if (ev.type === 'error' || ev.type === 'aborted') {
            succeeded = false;
          }

          await handleEngineEvent(ev, {
            conversationId: params.conversationId,
            parentId: currentParentId,
            model: params.conversationModel,
            provider: params.provider,
            requestModel: params.requestModel,
            onToolResult: (tr) => {
              const block: ContentBlock = {
                type: 'tool_result',
                tool_use_id: tr.tool_use_id,
                content: tr.content,
                is_error: tr.is_error,
              };
              if (lastAssistantId) {
                const snap = turnSnapshots.get(lastAssistantId);
                if (snap) {
                  snap.blocks.push(block);
                  // 每次 tool_result 产生后立即串行原子 UPSERT 写入 SQLite，杜绝重载 400
                  persistSnapshot(snap);
                }
                if (useChatStore.getState().conversationId === params.conversationId) {
                  useChatStore.getState().appendContentBlock(lastAssistantId, block);
                }
              }
            },
            onPersist: (blocks, usage) => {
              const assistantId = lastAssistantId;
              const convId = params.conversationId;
              const snap = assistantId ? turnSnapshots.get(assistantId) : undefined;
              if (snap) {
                snap.usage = usage ?? snap.usage;
                persistSnapshot(snap);
              } else if (assistantId && convId) {
                persistSnapshot({
                  messageId: assistantId,
                  parentId: currentParentId,
                  blocks: [...blocks],
                  usage: usage ?? null,
                });
              }

              // 自动从文本中的代码块抽取可渲染 Artifacts
              if (assistantId && convId) {
                const markdown = extractTextFromBlocks(snap?.blocks ?? blocks);
                const existing = useArtifactsStore
                  .getState()
                  .getConversationArtifacts(convId);
                const detected = detectArtifactsFromMarkdown(markdown, {
                  conversationId: convId,
                  messageId: assistantId,
                  existingArtifacts: existing,
                });
                for (const item of detected) {
                  void useArtifactsStore
                    .getState()
                    .saveArtifact(item)
                    .catch(() => {});
                }
                currentParentId = assistantId;
              }
            },
            onAborted: () => {
              if (!lastAssistantId) return;
              const snap = turnSnapshots.get(lastAssistantId);
              if (snap && snap.blocks.length > 0) {
                persistSnapshot(snap);
              }
            },
          });
        }
      } catch (err) {
        succeeded = false;
        const isCurrentView =
          useChatStore.getState().conversationId === params.conversationId;
        if (!controller.signal.aborted && isCurrentView) {
          const msg = err instanceof Error ? err.message : String(err);
          useChatStore
            .getState()
            .setError(
              formatProviderChatError(msg, params.provider, params.requestModel),
            );
        }
        if (lastAssistantId) {
          const snap = turnSnapshots.get(lastAssistantId);
          if (snap && snap.blocks.length > 0) {
            persistSnapshot(snap);
          }
          if (isCurrentView) {
            const currentStore = useChatStore.getState();
            const failedAssistant = currentStore.messages.find(
              (m) => m.id === lastAssistantId,
            );
            if (failedAssistant && failedAssistant.content.length === 0) {
              currentStore.removeMessage(lastAssistantId);
            } else if (failedAssistant) {
              currentStore.updateMessage(lastAssistantId, (m) => ({
                ...m,
                streaming: false,
              }));
            }
          }
        }
      } finally {
        // 等待本轮涉及的消息持久化队列落盘
        const pendingPersists = Array.from(turnSnapshots.keys())
          .map((id) => messagePersistQueues.get(id))
          .filter((p): p is Promise<void> => Boolean(p));
        if (pendingPersists.length > 0) {
          await Promise.allSettled(pendingPersists);
        }

        releaseSendLock(params.runToken, controller);
        try {
          const refreshed = await conversationApi.get(params.conversationId);
          useConversationsStore.getState().upsert(refreshed);
        } catch {
          // ignore
        }
      }

      const finalAssistantText = generatedTurns
        .map((m) => extractTextFromBlocks(m.content))
        .filter(Boolean)
        .join('\n\n');
      return { finalAssistantText, succeeded: succeeded && !controller.signal.aborted };
    },
    [],
  );

  const send = useCallback(
    async (opts: SendOptions) => {
      const text = opts.text.trim();
      const hasAttachments = Boolean(opts.attachments && opts.attachments.length > 0);
      if (!text && !hasAttachments) return;

      // 支持 `/compact` 压缩命令
      if (text === '/compact' || text.startsWith('/compact ')) {
        const focus = text.slice('/compact'.length).trim() || undefined;
        await compactConversation(focus);
        return;
      }

      // 入口同步占锁 + 单调 runToken，彻底杜绝快速连点建重复会话与异常锁死
      const myToken = acquireSendLock();
      let handedOffToCycle = false;

      try {
        const chatState = useChatStore.getState();
        let conversationId = chatState.conversationId;
        let conv =
          useConversationsStore
            .getState()
            .list.find((c) => c.id === conversationId) ?? null;

        const settings = useSettingsStore.getState();
        const wsState = useWorkspacesStore.getState();
        const activeWorkspaceId =
          opts.workspaceId !== undefined
            ? opts.workspaceId
            : (conv?.workspace_id ?? wsState.activeWorkspaceId);
        const activeWorkspace =
          wsState.workspaces.find((w) => w.id === activeWorkspaceId) ?? null;

        const activeProfileId =
          opts.agentProfileId !== undefined
            ? opts.agentProfileId
            : (conv?.agent_profile_id ?? useAgentsStore.getState().activeProfileId);
        const activeProfile = getAgentProfileById(activeProfileId);

        // 欢迎页（!conv）与 HeaderModelPicker 保持所见即所得：优先尊重用户当前选中的 settings.defaultModel，
        // 仅在未设置时再回退到角色/工作区默认模型，避免工作区 defaultModel 静默劫持并回写用户刚选好的模型。
        const preferredModel =
          opts.model ??
          conv?.model ??
          (settings.defaultModel.trim() ||
            activeProfile?.model ||
            activeWorkspace?.defaultModel ||
            '');

        let runtime: ResolvedRuntimeModel;
        try {
          runtime = await resolveRuntimeModel(preferredModel);
        } catch (err) {
          const msg = err instanceof Error ? err.message : '未配置 API Key';
          chatState.setError(msg);
          throw err;
        }

        if (
          runtime.conversationModel !== settings.defaultModel &&
          !opts.model &&
          !conv
        ) {
          settings.setDefaultModel(runtime.conversationModel);
        }

        const effectiveApprovalMode: ApprovalMode =
          opts.approvalMode ??
          conv?.approval_mode ??
          activeWorkspace?.approvalMode ??
          settings.defaultApprovalMode;

        const isFirstUserTurn = useChatStore.getState().messages.length === 0;
        const previewTitle = autoTitle(
          text || opts.attachments?.[0]?.name || '新会话',
          24,
        );
        let shouldAutoTitle = false;

        // 2. 确保有当前会话
        if (!conv) {
          const created = await conversationApi.create({
            title: previewTitle,
            model: runtime.conversationModel,
            system_prompt: opts.system ?? null,
            thinking_enabled: opts.thinkingEnabled ?? settings.defaultThinkingEnabled,
            thinking_budget:
              opts.thinkingBudget ??
              activeProfile?.thinkingBudget ??
              settings.defaultThinkingBudget,
            workspace_id: activeWorkspaceId ?? null,
            agent_profile_id: activeProfileId ?? null,
            approval_mode: effectiveApprovalMode,
          });
          useConversationsStore.getState().upsert(created);
          useConversationsStore.getState().setCurrent(created.id);
          useApprovalsStore.getState().syncConversationSession(created.id);
          useChatStore.getState().setConversation(created.id, []);
          conversationId = created.id;
          conv = created;
          shouldAutoTitle = Boolean(text);
        } else {
          const needsPreviewTitle =
            isFirstUserTurn && isDefaultConversationTitle(conv.title) && Boolean(text);
          if (needsPreviewTitle) {
            shouldAutoTitle = true;
          }
          if (
            needsPreviewTitle ||
            opts.model ||
            runtime.conversationModel !== conv.model ||
            opts.system !== undefined ||
            opts.thinkingEnabled !== undefined ||
            opts.thinkingBudget !== undefined ||
            opts.workspaceId !== undefined ||
            opts.agentProfileId !== undefined ||
            opts.approvalMode !== undefined
          ) {
            const patch: Parameters<typeof conversationApi.update>[0] = { id: conv.id };
            if (needsPreviewTitle) patch.title = previewTitle;
            if (opts.model || runtime.conversationModel !== conv.model) {
              patch.model = runtime.conversationModel;
            }
            if (opts.system !== undefined) patch.system_prompt = opts.system;
            if (opts.thinkingEnabled !== undefined) {
              patch.thinking_enabled = opts.thinkingEnabled;
            }
            if (opts.thinkingBudget !== undefined) {
              patch.thinking_budget = opts.thinkingBudget;
            }
            if (opts.workspaceId !== undefined) patch.workspace_id = opts.workspaceId;
            if (opts.agentProfileId !== undefined) {
              patch.agent_profile_id = opts.agentProfileId;
            }
            if (opts.approvalMode !== undefined) {
              patch.approval_mode = opts.approvalMode;
            }
            await conversationApi.update(patch);
            const refreshed = await conversationApi.get(conv.id);
            useConversationsStore.getState().upsert(refreshed);
            conv = refreshed;
          }
        }

        useChatStore.getState().setStreaming(true);
        useChatStore.getState().setError(null);
        useChatStore.getState().clearSubagents();

        // 3. 构造并落库 user message（带 parentId 与 attachments）
        const activeBranchMessages = useChatStore.getState().messages;
        const parentId =
          opts.parentId !== undefined
            ? opts.parentId
            : (activeBranchMessages[activeBranchMessages.length - 1]?.id ?? null);

        const userBlocks = buildUserContentBlocks(
          text,
          opts.attachments,
          opts.mentions,
        );
        const userMsg: ChatMessage = {
          id: uuid(),
          parentId,
          role: 'user',
          content: userBlocks,
          attachments: opts.attachments,
          createdAt: now(),
        };
        useChatStore.getState().appendMessage(userMsg);
        if (conversationId) {
          await messageApi
            .save({
              id: userMsg.id,
              conversation_id: conversationId,
              parent_id: parentId,
              role: 'user',
              content: JSON.stringify(userMsg.content),
              thinking: null,
              tool_calls: null,
              tool_results: null,
              attachments: opts.attachments?.length
                ? JSON.stringify(opts.attachments)
                : null,
              model: null,
              usage: null,
            })
            .catch((e) => console.warn('save user message failed', e));
        }

        const thinkingEnabled = opts.thinkingEnabled ?? Boolean(conv.thinking_enabled);
        const thinkingBudget =
          opts.thinkingBudget ??
          conv.thinking_budget ??
          activeProfile?.thinkingBudget ??
          useSettingsStore.getState().defaultThinkingBudget;
        const thinking =
          thinkingEnabled && runtime.supportsThinking
            ? { budget_tokens: thinkingBudget }
            : null;

        const system = await composeWorkstationSystemPrompt({
          baseSystem: opts.system ?? conv.system_prompt,
          workspaceId: activeWorkspaceId,
          agentProfileId: activeProfileId,
        });

        const baseHistorySnapshot = [...useChatStore.getState().messages];
        handedOffToCycle = true;
        const cycleResult = await runAssistantCycle({
          runToken: myToken,
          conversationId: conversationId!,
          conversationModel: runtime.conversationModel,
          requestModel: runtime.requestModel,
          provider: runtime.provider,
          apiKey: runtime.apiKey,
          system,
          thinking,
          workspaceId: activeWorkspaceId,
          workspaceRoot: activeWorkspace?.rootPath,
          agentProfileId: activeProfileId,
          approvalMode: effectiveApprovalMode,
          maxRounds: opts.maxRounds,
          parentMessageId: userMsg.id,
          baseHistory: baseHistorySnapshot,
        });

        // 首轮对话且原本是默认标题时，异步用 quickModel || convModel 提炼 6-14 字智能短标题
        if (shouldAutoTitle && cycleResult.succeeded && conversationId) {
          const titleModel =
            useSettingsStore.getState().quickModel.trim() || runtime.conversationModel;
          void generateSmartConversationTitle({
            conversationId,
            expectedTitle: conv.title,
            userText: text,
            assistantText: cycleResult.finalAssistantText,
            preferredModel: titleModel,
          });
        }
      } finally {
        if (!handedOffToCycle) {
          releaseSendLock(myToken);
        }
      }
    },
    [compactConversation, runAssistantCycle],
  );

  /** 编辑某条历史用户消息并创建新的对话分支（保留旧分支可切换） */
  const editAndFork = useCallback(
    async (messageId: string, newText: string, extraOpts?: Partial<SendOptions>) => {
      const store = useChatStore.getState();
      const pool = store.allMessages.length > 0 ? store.allMessages : store.messages;
      const target = pool.find((m) => m.id === messageId);
      if (!target || target.role !== 'user') return;

      const idx = store.messages.findIndex((m) => m.id === messageId);
      const fallbackParent = idx > 0 ? (store.messages[idx - 1]?.id ?? null) : null;
      const parentId =
        target.parentId !== undefined ? target.parentId : fallbackParent;

      await send({
        ...extraOpts,
        text: newText,
        attachments: extraOpts?.attachments ?? target.attachments,
        parentId,
      });
    },
    [send],
  );

  /** 对指定助手消息重新生成一条兄弟分支回答（可选切换不同模型，绝不直接篡改 store 派生数组） */
  const regenerate = useCallback(
    async (assistantMessageId: string, overrideModel?: string) => {
      const myToken = acquireSendLock();
      let handedOffToCycle = false;

      try {
        const chatState = useChatStore.getState();
        const conversationId = chatState.conversationId;
        if (!conversationId) return;

        const pool =
          chatState.allMessages.length > 0 ? chatState.allMessages : chatState.messages;
        const target = pool.find((m) => m.id === assistantMessageId);
        if (!target || target.role !== 'assistant') return;

        const activeIdx = chatState.messages.findIndex((m) => m.id === assistantMessageId);
        const parentUserId =
          target.parentId !== undefined
            ? target.parentId
            : activeIdx > 0
              ? (chatState.messages[activeIdx - 1]?.id ?? null)
              : null;

        if (parentUserId) {
          useChatStore.getState().switchBranch(parentUserId);
        }

        const conv =
          useConversationsStore
            .getState()
            .list.find((c) => c.id === conversationId) ?? null;
        const settings = useSettingsStore.getState();
        const wsState = useWorkspacesStore.getState();
        const activeWorkspaceId = conv?.workspace_id ?? wsState.activeWorkspaceId;
        const activeWorkspace =
          wsState.workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
        const activeProfileId =
          conv?.agent_profile_id ?? useAgentsStore.getState().activeProfileId;

        let runtime: ResolvedRuntimeModel;
        try {
          runtime = await resolveRuntimeModel(
            overrideModel ?? conv?.model ?? settings.defaultModel,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : '未配置 API Key';
          useChatStore.getState().setError(msg);
          throw err;
        }

        useChatStore.getState().setStreaming(true);
        useChatStore.getState().setError(null);
        useChatStore.getState().clearSubagents();

        const thinkingEnabled = Boolean(conv?.thinking_enabled);
        const thinkingBudget =
          conv?.thinking_budget ?? settings.defaultThinkingBudget;
        const thinking =
          thinkingEnabled && runtime.supportsThinking
            ? { budget_tokens: thinkingBudget }
            : null;

        const system = await composeWorkstationSystemPrompt({
          baseSystem: conv?.system_prompt,
          workspaceId: activeWorkspaceId,
          agentProfileId: activeProfileId,
        });

        // 构造干净的历史切片（保留至 parentUserId 为止），绝不直接覆写 store.messages 破坏分支树
        const currentBranch = useChatStore
          .getState()
          .messages.filter((m) => m.id !== assistantMessageId);
        let historySlice = currentBranch;
        if (parentUserId) {
          const cutIdx = currentBranch.findIndex((m) => m.id === parentUserId);
          if (cutIdx >= 0) {
            historySlice = currentBranch.slice(0, cutIdx + 1);
          }
        }

        handedOffToCycle = true;
        await runAssistantCycle({
          runToken: myToken,
          conversationId,
          conversationModel: runtime.conversationModel,
          requestModel: runtime.requestModel,
          provider: runtime.provider,
          apiKey: runtime.apiKey,
          system,
          thinking,
          workspaceId: activeWorkspaceId,
          workspaceRoot: activeWorkspace?.rootPath,
          agentProfileId: activeProfileId,
          approvalMode:
            conv?.approval_mode ??
            activeWorkspace?.approvalMode ??
            settings.defaultApprovalMode,
          parentMessageId: parentUserId,
          baseHistory: historySlice,
        });
      } finally {
        if (!handedOffToCycle) {
          releaseSendLock(myToken);
        }
      }
    },
    [runAssistantCycle],
  );

  const switchBranch = useCallback((messageId: string) => {
    useChatStore.getState().switchBranch(messageId);
  }, []);

  return {
    send,
    cancel,
    compactConversation,
    editAndFork,
    regenerate,
    switchBranch,
    isStreaming,
    error,
  };
}

/**
 * 把 engine event 翻译成 store 副作用。
 * - 按 conversationId 隔离流式 UI 写入，切走会话时不再污染目标会话视图；
 * - text_delta / thinking_delta 合并到**最后一个**同类型块，保持 `[text, tool_use, text]` 顺序；
 * - aborted 事件落库已生成部分内容或移除空占位气泡。
 */
export async function handleEngineEvent(
  ev: EngineEvent,
  hooks: {
    conversationId?: string;
    parentId?: string | null;
    model?: string;
    provider?: ProviderId;
    requestModel?: string;
    onToolResult: (tr: ToolResult) => void;
    onPersist: (blocks: ContentBlock[], usage?: Usage | null) => void;
    onAborted?: () => void;
  },
): Promise<void> {
  const store = useChatStore.getState();
  const isActiveView =
    !hooks.conversationId || store.conversationId === hooks.conversationId;

  switch (ev.type) {
    case 'turn_start': {
      if (!isActiveView) return;
      store.appendMessage({
        id: ev.messageId,
        ...(hooks.parentId !== undefined ? { parentId: hooks.parentId } : {}),
        ...(hooks.model ? { model: hooks.model } : {}),
        role: 'assistant',
        content: [],
        streaming: true,
        createdAt: now(),
      });
      return;
    }
    case 'text_delta': {
      if (!isActiveView) return;
      const msg = store.messages.find((m) => m.id === ev.messageId);
      if (!msg) return;
      const last = msg.content[msg.content.length - 1];
      if (!last || last.type !== 'text') {
        store.appendContentBlock(ev.messageId, { type: 'text', text: ev.text });
      } else {
        store.updateMessage(ev.messageId, (m) => {
          const next = m.content.slice();
          const lastIdx = next.length - 1;
          const cur = next[lastIdx];
          if (cur && cur.type === 'text') {
            next[lastIdx] = { type: 'text', text: cur.text + ev.text };
          } else {
            next.push({ type: 'text', text: ev.text });
          }
          return { ...m, content: next };
        });
      }
      return;
    }
    case 'thinking_delta': {
      if (!isActiveView) return;
      const msg = store.messages.find((m) => m.id === ev.messageId);
      if (!msg) return;
      const last = msg.content[msg.content.length - 1];
      if (!last || last.type !== 'thinking') {
        store.appendContentBlock(ev.messageId, {
          type: 'thinking',
          thinking: ev.thinking,
        });
      } else {
        store.updateMessage(ev.messageId, (m) => {
          const next = m.content.slice();
          const lastIdx = next.length - 1;
          const cur = next[lastIdx];
          if (cur && cur.type === 'thinking') {
            next[lastIdx] = {
              ...cur,
              thinking: cur.thinking + ev.thinking,
            };
          } else {
            next.push({ type: 'thinking', thinking: ev.thinking });
          }
          return { ...m, content: next };
        });
      }
      return;
    }
    case 'thinking_signature_delta': {
      if (!isActiveView) return;
      const msg = store.messages.find((m) => m.id === ev.messageId);
      if (!msg) return;
      const last = msg.content[msg.content.length - 1];
      if (!last || last.type !== 'thinking') {
        store.appendContentBlock(ev.messageId, {
          type: 'thinking',
          thinking: '',
          signature: ev.signature,
        });
      } else {
        store.updateMessage(ev.messageId, (m) => {
          const next = m.content.slice();
          const lastIdx = next.length - 1;
          const cur = next[lastIdx];
          if (cur && cur.type === 'thinking') {
            next[lastIdx] = {
              ...cur,
              signature: (cur.signature ?? '') + ev.signature,
            };
          } else {
            next.push({ type: 'thinking', thinking: '', signature: ev.signature });
          }
          return { ...m, content: next };
        });
      }
      return;
    }
    case 'redacted_thinking': {
      if (!isActiveView) return;
      store.appendContentBlock(ev.messageId, {
        type: 'redacted_thinking',
        data: ev.data,
      });
      return;
    }
    case 'tool_use_start': {
      if (!isActiveView) return;
      store.appendContentBlock(ev.messageId, {
        type: 'tool_use',
        id: ev.id,
        name: ev.name,
        input: {},
      });
      return;
    }
    case 'tool_use_end': {
      if (!isActiveView) return;
      store.updateMessage(ev.messageId, (m) => {
        const next = m.content.map((b) =>
          b.type === 'tool_use' && b.id === ev.id ? { ...b, input: ev.input } : b,
        );
        return { ...m, content: next };
      });
      return;
    }
    case 'subagent_start': {
      if (!isActiveView) return;
      store.setSubagentStart({
        toolUseId: ev.toolUseId,
        subagentId: ev.subagentId,
        task: ev.task,
        role: ev.role,
        model: ev.model,
      });
      return;
    }
    case 'subagent_done': {
      if (!isActiveView) return;
      store.setSubagentDone(ev.toolUseId, {
        ok: ev.ok,
        summary: ev.summary,
        turns: ev.turns,
      });
      return;
    }
    case 'turn_done': {
      if (isActiveView) {
        store.finalizeMessage(ev.messageId, ev.usage);
      }
      const msg = isActiveView
        ? useChatStore.getState().messages.find((m) => m.id === ev.messageId)
        : undefined;
      hooks.onPersist(msg?.content ?? [], ev.usage);
      return;
    }
    case 'tool_result': {
      hooks.onToolResult({
        tool_use_id: ev.toolUseId,
        content: ev.content,
        is_error: ev.isError,
      });
      return;
    }
    case 'aborted': {
      if (isActiveView) {
        const streamingAssistant = [...store.messages]
          .reverse()
          .find((message) => message.role === 'assistant' && message.streaming);
        if (streamingAssistant) {
          if (streamingAssistant.content.length === 0) {
            store.removeMessage(streamingAssistant.id);
          } else {
            store.finalizeMessage(streamingAssistant.id, streamingAssistant.usage ?? null);
            hooks.onPersist(
              streamingAssistant.content,
              streamingAssistant.usage ?? null,
            );
          }
        }
      }
      hooks.onAborted?.();
      return;
    }
    case 'error': {
      if (isActiveView) {
        const streamingAssistant = [...store.messages]
          .reverse()
          .find((message) => message.role === 'assistant' && message.streaming);
        if (streamingAssistant) {
          if (streamingAssistant.content.length === 0) {
            store.removeMessage(streamingAssistant.id);
          } else {
            store.updateMessage(streamingAssistant.id, (message) => ({
              ...message,
              streaming: false,
            }));
          }
        }
        const message = hooks.provider
          ? formatProviderChatError(ev.message, hooks.provider, hooks.requestModel)
          : ev.message;
        store.setError(message);
      }
      return;
    }
    case 'tool_approval_required':
    case 'tool_approval_resolved':
    case 'final_done':
    case 'tool_executing':
    case 'tool_use_delta':
      return;
  }
}
