/**
 * useChat hook (Claw 2.0)
 *
 * 业务层负责"上下文装配 + 事件订阅 + 副作用分发 + 分支管理"：
 * - 自动注入激活工作区规则（AGENTS.md）、长期记忆、已选 SKILL.md 与 `@` 引用上下文
 * - 完整支持图片/文档多模态附件、审批门禁、子代理进度、Artifacts 自动抽取与 Token 统计落库
 * - 原生支持 `/compact` 上下文压缩、`editAndFork` 编辑分叉与 `regenerate` 重新生成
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
import { filterEnabled } from '@/lib/tools/builtin';
import { mergeToolDefinitions } from '@/lib/tools/executor';
import { now, uuid } from '@/lib/utils';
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

let activeAbortController: AbortController | null = null;
let activeSending = false;

/** 计算本轮聊天可暴露给模型的工具列表（支持按 AgentProfile 收窄工具和 MCP server）。 */
export async function resolveChatTools(
  disabledBuiltins: readonly string[],
  options?: ResolveChatToolsOptions,
): Promise<ToolDefinition[]> {
  let builtinTools = filterEnabled(disabledBuiltins);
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

  // 2. 已启用的长期记忆（全局 + 当前工作区）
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
  activeAbortController?.abort();
  activeAbortController = null;
  activeSending = false;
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

export function useChat() {
  // v1.3:细粒度 selector,避免整 store 订阅
  const isStreaming = useChatStore((s) => s.isStreaming);
  const error = useChatStore((s) => s.error);

  const cancel = useCallback(() => cancelActiveChatStream(), []);

  /** 执行 `/compact` 对话压缩：总结当前分支历史并开启干净接续点 */
  const compactConversation = useCallback(async (focusInstruction?: string) => {
    const chatState = useChatStore.getState();
    const convId = chatState.conversationId;
    const currentMessages = chatState.messages;
    if (!convId || currentMessages.length === 0) return;
    if (activeSending) {
      throw new Error('正在处理上一条消息，请稍候');
    }

    const conv =
      useConversationsStore.getState().list.find((c) => c.id === convId) ?? null;
    const settings = useSettingsStore.getState();
    const runtime = await resolveRuntimeModel(conv?.model ?? settings.defaultModel);

    activeSending = true;
    chatState.setStreaming(true);
    chatState.setError(null);
    const controller = new AbortController();
    activeAbortController = controller;

    try {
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

      // 将新压缩消息作为新的根分支激活，保留历史分支可随时切换
      useChatStore.getState().appendMessage(compactedMsg);
      useChatStore.getState().switchBranch(compactedMsg.id);
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        useChatStore
          .getState()
          .setError(
            formatProviderChatError(msg, runtime.provider, runtime.requestModel),
          );
      }
      throw err;
    } finally {
      activeSending = false;
      if (activeAbortController === controller) activeAbortController = null;
      useChatStore.getState().setStreaming(false);
    }
  }, []);

  /** 核心执行助手轮次（供 send / editAndFork / regenerate 复用） */
  const runAssistantCycle = useCallback(
    async (params: {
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
    }) => {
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
          history: () => useChatStore.getState().messages,
          nextAssistantId: () => uuid(),
          signal: controller.signal,
        });

        for await (const ev of gen) {
          if (ev.type === 'turn_start') {
            lastAssistantId = ev.messageId;
          }

          await handleEngineEvent(ev, {
            parentId: currentParentId,
            model: params.conversationModel,
            provider: params.provider,
            requestModel: params.requestModel,
            onToolResult: (tr) => {
              if (lastAssistantId) {
                useChatStore.getState().appendContentBlock(lastAssistantId, {
                  type: 'tool_result',
                  tool_use_id: tr.tool_use_id,
                  content: tr.content,
                  is_error: tr.is_error,
                });
              }
            },
            onPersist: (blocks, usage) => {
              const assistantId = lastAssistantId;
              const convId = params.conversationId;
              const parentForSave = currentParentId;
              if (assistantId && convId) {
                const { content, thinking: t, toolCalls } =
                  serializeAssistantContent(blocks);
                void messageApi
                  .remove(assistantId)
                  .catch(() => {})
                  .then(() =>
                    messageApi.save({
                      id: assistantId,
                      conversation_id: convId,
                      parent_id: parentForSave,
                      role: 'assistant',
                      content,
                      thinking: t,
                      tool_calls: toolCalls,
                      tool_results: null,
                      model: params.conversationModel,
                      usage: usage ? JSON.stringify(usage) : null,
                    }),
                  )
                  .catch((e) => console.warn('save assistant message failed', e));

                // 自动从文本中的代码块抽取可渲染 Artifacts
                const markdown = extractTextFromBlocks(blocks);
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
              }
              if (assistantId) {
                currentParentId = assistantId;
              }
            },
          });
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          useChatStore
            .getState()
            .setError(
              formatProviderChatError(msg, params.provider, params.requestModel),
            );
        }
        if (lastAssistantId) {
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
      } finally {
        activeSending = false;
        if (activeAbortController === controller) {
          activeAbortController = null;
        }
        useChatStore.getState().setStreaming(false);
        try {
          const refreshed = await conversationApi.get(params.conversationId);
          useConversationsStore.getState().upsert(refreshed);
        } catch {
          // ignore
        }
      }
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

      if (activeSending) {
        throw new Error('正在处理上一条消息，请稍候');
      }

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
        'ask';

      // 2. 确保有当前会话
      if (!conv) {
        const created = await conversationApi.create({
          title: (text || opts.attachments?.[0]?.name || '新会话').slice(0, 20),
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
        useChatStore.getState().setConversation(created.id, []);
        conversationId = created.id;
        conv = created;
      } else if (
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

      activeSending = true;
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

      await runAssistantCycle({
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
      });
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

  /** 对指定助手消息重新生成一条兄弟分支回答（可选切换不同模型） */
  const regenerate = useCallback(
    async (assistantMessageId: string, overrideModel?: string) => {
      if (activeSending) {
        throw new Error('正在处理上一条消息，请稍候');
      }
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

      activeSending = true;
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

      // 确保 history 不把旧 assistant 兄弟带进本轮请求
      const baseHistory = useChatStore
        .getState()
        .messages.filter((m) => m.id !== assistantMessageId);
      if (parentUserId) {
        const cutIdx = baseHistory.findIndex((m) => m.id === parentUserId);
        if (cutIdx >= 0) {
          useChatStore.setState({ messages: baseHistory.slice(0, cutIdx + 1) });
        }
      }

      await runAssistantCycle({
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
        approvalMode: conv?.approval_mode ?? activeWorkspace?.approvalMode ?? 'ask',
        parentMessageId: parentUserId,
      });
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
 * 抽成单独函数,便于单测 + 主流程更线性。
 */
export async function handleEngineEvent(
  ev: EngineEvent,
  hooks: {
    parentId?: string | null;
    model?: string;
    provider?: ProviderId;
    requestModel?: string;
    onToolResult: (tr: ToolResult) => void;
    onPersist: (blocks: ContentBlock[], usage?: Usage | null) => void;
  },
): Promise<void> {
  const store = useChatStore.getState();
  switch (ev.type) {
    case 'turn_start': {
      // 在 store 里建 assistant 占位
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
      // 第一个 delta 用 append,后续用 update 合并
      const msg = store.messages.find((m) => m.id === ev.messageId);
      if (!msg) return;
      const hasText = msg.content.some((b) => b.type === 'text');
      if (!hasText) {
        store.appendContentBlock(ev.messageId, { type: 'text', text: ev.text });
      } else {
        store.updateMessage(ev.messageId, (m) => {
          const next = m.content.slice();
          const idx = next.findIndex((b) => b.type === 'text');
          if (idx >= 0) {
            const cur = next[idx];
            if (cur && cur.type === 'text') {
              next[idx] = { type: 'text', text: cur.text + ev.text };
            }
          }
          return { ...m, content: next };
        });
      }
      return;
    }
    case 'thinking_delta': {
      const msg = store.messages.find((m) => m.id === ev.messageId);
      if (!msg) return;
      const hasT = msg.content.some((b) => b.type === 'thinking');
      if (!hasT) {
        store.appendContentBlock(ev.messageId, { type: 'thinking', thinking: ev.thinking });
      } else {
        store.updateMessage(ev.messageId, (m) => {
          const next = m.content.slice();
          const idx = next.findIndex((b) => b.type === 'thinking');
          if (idx >= 0) {
            const cur = next[idx];
            if (cur && cur.type === 'thinking') {
              next[idx] = { type: 'thinking', thinking: cur.thinking + ev.thinking };
            }
          }
          return { ...m, content: next };
        });
      }
      return;
    }
    case 'tool_use_start': {
      store.appendContentBlock(ev.messageId, {
        type: 'tool_use',
        id: ev.id,
        name: ev.name,
        input: {},
      });
      return;
    }
    case 'tool_use_end': {
      store.updateMessage(ev.messageId, (m) => {
        const next = m.content.map((b) =>
          b.type === 'tool_use' && b.id === ev.id ? { ...b, input: ev.input } : b,
        );
        return { ...m, content: next };
      });
      return;
    }
    case 'subagent_start': {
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
      store.setSubagentDone(ev.toolUseId, {
        ok: ev.ok,
        summary: ev.summary,
        turns: ev.turns,
      });
      return;
    }
    case 'turn_done': {
      store.finalizeMessage(ev.messageId, ev.usage);
      const msg = useChatStore
        .getState()
        .messages.find((m) => m.id === ev.messageId);
      if (msg) hooks.onPersist(msg.content, ev.usage);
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
    case 'error': {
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
      return;
    }
    case 'tool_approval_required':
    case 'tool_approval_resolved':
    case 'aborted':
    case 'final_done':
    case 'tool_executing':
    case 'tool_use_delta':
      return;
  }
}
