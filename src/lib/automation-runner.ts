/**
 * Claw 2.0 真实定时自动化执行引擎 (`automation-runner`)
 *
 * 彻底取代空壳 mock，统一接管手动「立即运行」与 Rust Cron `automation-due`：
 * 1. 解析目标工作区、Agent Profile、模型、API Key 与可用工具；
 * 2. 创建真实 Conversation 并落库用户消息；
 * 3. 调用 `runChatTurn`（使用非交互审批策略 `workspace-auto` 或 `read-only`，绝不死等人工审批）；
 * 4. 完整持久化每轮助手消息（含 thinking / tool_calls / tool_results / usage）与提取的 Artifacts；
 * 5. 调用 `recordRun` 写入真实 `conversationId`、状态与摘要。
 */

import { composeWorkstationSystemPrompt, resolveChatTools } from '@/hooks/useChat';
import { detectArtifactsFromMarkdown } from '@/lib/artifacts';
import {
  resolveMaxTokens,
  runChatTurn,
  serializeAssistantContent,
} from '@/lib/chat-engine';
import { conversationApi, messageApi } from '@/lib/db';
import { getApiKey, listConfiguredProviders } from '@/lib/keyring';
import {
  formatProviderChatError,
  resolveRuntimeTarget,
} from '@/lib/model-routing';
import { now, uuid } from '@/lib/utils';
import { loadWorkspaceContext } from '@/lib/workstation';
import { getAgentProfileById } from '@/stores/agents';
import { useArtifactsStore } from '@/stores/artifacts';
import { useAutomationsStore } from '@/stores/automations';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMemoriesStore } from '@/stores/memories';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { ApprovalMode, AutomationTask } from '@/types/workstation';

export interface AutomationExecutionResult {
  ok: boolean;
  summary: string;
  conversationId: string | null;
}

const AUTOMATION_TIMEOUT_MS = 5 * 60 * 1000;
const AUTOMATION_MAX_ROUNDS = 15;

function extractPlainText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function buildRunSummary(text: string, fallbackName: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return `定时任务「${fallbackName}」已执行完成（无文本输出）。`;
  return cleaned.length > 360 ? `${cleaned.slice(0, 360)}…` : cleaned;
}

/**
 * 真实执行一个自动化任务：创建对话、调用 Agent 引擎并完整落库与记录运行历史。
 */
export async function executeAutomationTask(
  task: AutomationTask,
): Promise<AutomationExecutionResult> {
  const autoStore = useAutomationsStore.getState();
  const runId = `arun_${uuid().slice(0, 8)}`;
  const startedAt = now();
  let conversationId: string | null = null;

  autoStore.markRunning(task.id, true);
  await autoStore
    .recordRun({
      id: runId,
      automationId: task.id,
      status: 'running',
      startedAt,
    })
    .catch(() => {});

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), AUTOMATION_TIMEOUT_MS);

  try {
    const settings = useSettingsStore.getState();
    const wsState = useWorkspacesStore.getState();
    const workspaceId = task.workspaceId ?? wsState.activeWorkspaceId ?? null;
    const workspace =
      wsState.workspaces.find((w) => w.id === workspaceId) ?? null;

    const profile = getAgentProfileById(task.agentProfileId ?? null);

    // 解析目标模型与可用 Provider / API Key
    const preferredModel =
      task.model?.trim() ||
      profile?.model?.trim() ||
      workspace?.defaultModel?.trim() ||
      settings.defaultModel.trim();
    const configuredProviders = await listConfiguredProviders();
    const target = resolveRuntimeTarget(preferredModel, configuredProviders);
    if (!target) {
      throw new Error('未配置可用的模型服务 API Key，无法执行自动化任务');
    }
    const apiKey = await getApiKey(target.provider);

    // 无人值守审批策略：有工作区则允许工作区内文件读写（workspace-auto），否则只读（read-only），绝不阻塞等人工确认
    const approvalMode: ApprovalMode = workspace?.rootPath
      ? 'workspace-auto'
      : 'read-only';

    const tools = await resolveChatTools(useToolsStore.getState().disabled, {
      allowedBuiltins: profile?.enabledTools,
      allowedMcpServerIds: profile?.mcpServerIds,
    });

    const kbIds = Array.from(
      new Set([
        ...useKnowledgeStore.getState().selectedKbIds,
        ...(profile?.kbIds ?? []),
      ]),
    );

    // 组装系统提示词；若目标工作区并非当前激活工作区，顺带读取其规则上下文
    let systemPrompt = await composeWorkstationSystemPrompt({
      baseSystem: profile?.systemPrompt,
      workspaceId,
      agentProfileId: task.agentProfileId,
    });
    if (
      workspaceId &&
      wsState.activeContext?.workspace.id !== workspaceId
    ) {
      try {
        const wsCtx = await loadWorkspaceContext(workspaceId);
        const ruleBlocks = wsCtx.rulesFiles
          .filter((r) => r.content.trim().length > 0)
          .map((r) => `## Workspace Rules (${r.name})\n${r.content.trim()}`);
        const wsHeader = `## Active Workspace\nName: ${wsCtx.workspace.name}\nRoot: ${wsCtx.workspace.rootPath}`;
        systemPrompt = [systemPrompt, wsHeader, ...ruleBlocks]
          .filter(Boolean)
          .join('\n\n');
      } catch {
        // 读取规则失败不阻断执行
      }
    }

    // 1. 创建真实 Conversation
    const conv = await conversationApi.create({
      title: `[自动化] ${task.name}`.slice(0, 48),
      model: target.conversationModel,
      system_prompt: profile?.systemPrompt ?? null,
      thinking_enabled: false,
      thinking_budget: null,
      workspace_id: workspaceId,
      agent_profile_id: task.agentProfileId ?? null,
      approval_mode: approvalMode,
    });
    conversationId = conv.id;
    useConversationsStore.getState().upsert(conv);

    // 2. 创建并落库用户消息
    const userMsg: ChatMessage = {
      id: uuid(),
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: task.prompt.trim() }],
      createdAt: now(),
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

    // 3. 运行真实 Agent 执行循环
    const history: ChatMessage[] = [userMsg];
    let currentParentId: string | null = userMsg.id;
    let activeAssistant: ChatMessage | null = null;
    let activeUsage: Usage | null = null;
    let runError: string | null = null;

    const persistAssistant = async (msg: ChatMessage, usage: Usage | null) => {
      const { content, thinking, toolCalls, toolResults } =
        serializeAssistantContent(msg.content);
      await messageApi.save({
        id: msg.id,
        conversation_id: conv.id,
        parent_id: msg.parentId ?? null,
        role: 'assistant',
        content,
        thinking,
        tool_calls: toolCalls,
        tool_results: toolResults,
        model: target.conversationModel,
        usage: usage ? JSON.stringify(usage) : null,
      });
    };

    const gen = runChatTurn({
      provider: target.provider,
      apiKey,
      model: target.requestModel,
      system: systemPrompt,
      thinking: null,
      maxTokens: resolveMaxTokens(target.provider, null),
      tools,
      maxRounds: AUTOMATION_MAX_ROUNDS,
      approvalMode,
      workspaceRoot: workspace?.rootPath,
      workspaceId: workspaceId ?? undefined,
      conversationId: conv.id,
      kbIds,
      resolveSubagentTarget: async (subModelId) => {
        const subProviders = await listConfiguredProviders();
        const subTarget = resolveRuntimeTarget(subModelId, subProviders);
        if (!subTarget) return null;
        const subKey = await getApiKey(subTarget.provider);
        return {
          provider: subTarget.provider,
          requestModel: subTarget.requestModel,
          apiKey: subKey,
          supportsThinking: subTarget.supportsThinking,
        };
      },
      existingArtifacts: () =>
        useArtifactsStore.getState().getConversationArtifacts(conv.id),
      onArtifactCreated: (artifact) => {
        useArtifactsStore.getState().upsertLocal(artifact);
      },
      onCheckpointCreated: (checkpointId, filePath, diffText) => {
        useCheckpointsStore.getState().addLocalCheckpoint({
          id: checkpointId,
          conversationId: conv.id,
          messageId: activeAssistant?.id ?? null,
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
      history: () => history,
      nextAssistantId: () => uuid(),
      signal: controller.signal,
    });

    for await (const ev of gen) {
      switch (ev.type) {
        case 'turn_start': {
          activeUsage = null;
          activeAssistant = {
            id: ev.messageId,
            parentId: currentParentId,
            role: 'assistant',
            content: [],
            model: target.conversationModel,
            createdAt: now(),
          };
          history.push(activeAssistant);
          break;
        }
        case 'text_delta': {
          if (!activeAssistant) break;
          const last = activeAssistant.content[activeAssistant.content.length - 1];
          if (last && last.type === 'text') {
            last.text += ev.text;
          } else {
            activeAssistant.content.push({ type: 'text', text: ev.text });
          }
          break;
        }
        case 'thinking_delta': {
          if (!activeAssistant) break;
          const last = activeAssistant.content[activeAssistant.content.length - 1];
          if (last && last.type === 'thinking') {
            last.thinking += ev.thinking;
          } else {
            activeAssistant.content.push({ type: 'thinking', thinking: ev.thinking });
          }
          break;
        }
        case 'thinking_signature_delta': {
          if (!activeAssistant) break;
          const last = activeAssistant.content[activeAssistant.content.length - 1];
          if (last && last.type === 'thinking') {
            last.signature = (last.signature ?? '') + ev.signature;
          } else {
            activeAssistant.content.push({
              type: 'thinking',
              thinking: '',
              signature: ev.signature,
            });
          }
          break;
        }
        case 'redacted_thinking': {
          activeAssistant?.content.push({
            type: 'redacted_thinking',
            data: ev.data,
          });
          break;
        }
        case 'tool_use_start': {
          activeAssistant?.content.push({
            type: 'tool_use',
            id: ev.id,
            name: ev.name,
            input: {},
          });
          break;
        }
        case 'tool_use_end': {
          if (!activeAssistant) break;
          const targetBlock = activeAssistant.content.find(
            (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
              b.type === 'tool_use' && b.id === ev.id,
          );
          if (targetBlock) targetBlock.input = ev.input;
          break;
        }
        case 'turn_done': {
          activeUsage = ev.usage;
          if (activeAssistant) {
            activeAssistant.usage = ev.usage;
            await persistAssistant(activeAssistant, activeUsage);
            const markdown = extractPlainText(activeAssistant.content);
            if (markdown) {
              const existing = useArtifactsStore
                .getState()
                .getConversationArtifacts(conv.id);
              const detected = detectArtifactsFromMarkdown(markdown, {
                conversationId: conv.id,
                messageId: activeAssistant.id,
                existingArtifacts: existing,
              });
              for (const art of detected) {
                await useArtifactsStore
                  .getState()
                  .saveArtifact(art)
                  .catch(() => {});
              }
            }
            currentParentId = activeAssistant.id;
          }
          break;
        }
        case 'tool_result': {
          if (activeAssistant) {
            activeAssistant.content.push({
              type: 'tool_result',
              tool_use_id: ev.toolUseId,
              content: ev.content,
              is_error: ev.isError,
            });
            await persistAssistant(activeAssistant, activeUsage);
          }
          break;
        }
        case 'error': {
          runError = formatProviderChatError(
            ev.message,
            target.provider,
            target.requestModel,
          );
          break;
        }
        case 'aborted': {
          runError = '自动化任务执行超时或已中止';
          break;
        }
      }
    }

    // 刷新会话列表中的 updated_at
    try {
      const refreshed = await conversationApi.get(conv.id);
      useConversationsStore.getState().upsert(refreshed);
    } catch {
      // ignore
    }

    if (runError) {
      await autoStore
        .recordRun({
          id: runId,
          automationId: task.id,
          status: 'failed',
          startedAt,
          finishedAt: now(),
          conversationId,
          errorMessage: runError,
        })
        .catch(() => {});
      return { ok: false, summary: runError, conversationId };
    }

    const assistantOutputs = history
      .filter((m) => m.role === 'assistant')
      .map((m) => extractPlainText(m.content))
      .filter(Boolean);
    const finalText = assistantOutputs[assistantOutputs.length - 1] ?? '';
    const summary = buildRunSummary(finalText, task.name);

    await autoStore
      .recordRun({
        id: runId,
        automationId: task.id,
        status: 'success',
        startedAt,
        finishedAt: now(),
        summary,
        conversationId,
      })
      .catch(() => {});

    return { ok: true, summary, conversationId };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await autoStore
      .recordRun({
        id: runId,
        automationId: task.id,
        status: 'failed',
        startedAt,
        finishedAt: now(),
        conversationId,
        errorMessage: message,
      })
      .catch(() => {});
    return { ok: false, summary: message, conversationId };
  } finally {
    clearTimeout(timeoutHandle);
    autoStore.markRunning(task.id, false);
  }
}
