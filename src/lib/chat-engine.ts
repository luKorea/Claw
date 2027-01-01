/**
 * Chat engine (Claw 2.0 Agent Runtime)
 *
 * 把多轮 tool_use 状态机、工具审批门禁与子代理分派独立到纯引擎层。
 * 暴露 `runChatTurn(ctx)` 作为 AsyncGenerator，消费方只关心事件流。
 *
 * 核心能力：
 * - 默认最多 25 轮自主工具循环（可通过 `maxRounds` 调整，硬上限 50）
 * - 工具审批门禁（`read-only` / `ask` / `workspace-auto` / `full-auto` + 会话级授权）
 * - 原生 `spawn_subagent` 嵌套子代理调度（限制最大递归深度 2，避免无限递归）
 * - 浏览器预览降级流式仿真（仅在非 Tauri 且非 Vitest 的演示模式下触发）
 */

import type { ChatMessage, ContentBlock, Usage } from '@/types/claude';
import type { ProviderId } from '@/types/providers';
import type { ToolDefinition } from '@/types/tool';
import type {
  ApprovalDecision,
  ApprovalMode,
  ArtifactItem,
  MemoryEntry,
  ShellExecResult,
  ToolApprovalRequest,
  ToolApprovalRisk,
} from '@/types/workstation';
import { buildAdapterMessages } from '@/lib/providers/messages';
import {
  mergeStreamUsage,
  resolveAnthropicMaxTokens,
  type AdapterEvent,
  type AdapterRequest,
} from '@/lib/providers/types';
import {
  BROWSER_DEMO_API_KEY,
  shouldUseBrowserFallback,
} from '@/lib/tauri-bridge';
import { getToolRisk, isReadOnlyTool } from '@/lib/tools/builtin';
import { executeTool, type ToolExecOptions } from '@/lib/tools/executor';
import { now, uuid } from '@/lib/utils';

/** 引擎对外的事件流。一个 turn 可能 yield 几十个 delta 事件,直到 final_done。 */
export type EngineEvent =
  | { type: 'turn_start'; turn: number; messageId: string }
  | { type: 'text_delta'; messageId: string; text: string }
  | { type: 'thinking_delta'; messageId: string; thinking: string }
  | { type: 'thinking_signature_delta'; messageId: string; signature: string }
  | { type: 'redacted_thinking'; messageId: string; data: string }
  | { type: 'tool_use_start'; messageId: string; id: string; name: string }
  | { type: 'tool_use_delta'; messageId: string; id: string; inputDelta: string }
  | { type: 'tool_use_end'; messageId: string; id: string; input: unknown }
  | { type: 'tool_approval_required'; request: ToolApprovalRequest }
  | {
      type: 'tool_approval_resolved';
      requestId: string;
      toolUseId: string;
      toolName: string;
      decision: ApprovalDecision;
    }
  | {
      type: 'subagent_start';
      toolUseId: string;
      subagentId: string;
      task: string;
      role?: string;
      model: string;
    }
  | {
      type: 'subagent_done';
      toolUseId: string;
      subagentId: string;
      ok: boolean;
      summary: string;
      turns: number;
      usage: Usage | null;
    }
  | { type: 'tool_executing'; toolUseId: string; name: string }
  | { type: 'tool_result'; toolUseId: string; content: string; isError: boolean }
  | { type: 'turn_done'; turn: number; messageId: string; usage: Usage | null }
  | { type: 'final_done'; totalTurns: number; lastUsage: Usage | null }
  | { type: 'aborted' }
  | { type: 'error'; message: string; recoverable: boolean };

export interface ChatTurnContext {
  provider: ProviderId;
  apiKey: string;
  model: string;
  system?: string;
  thinking: { budget_tokens: number } | null;
  maxTokens: number;
  tools: ToolDefinition[];
  /** 拉取最新历史消息的闭包。引擎每轮都会调,绕闭包陷阱。 */
  history: () => ChatMessage[];
  /** 注入 assistant 消息 id 工厂 */
  nextAssistantId: () => string;
  signal: AbortSignal;
  /** 单 turn 最大工具循环轮数（默认 25，上限 50） */
  maxRounds?: number;
  /** 审批策略模式（未传入且无 requestApproval 时保留旧行为） */
  approvalMode?: ApprovalMode;
  /** 当前会话已被用户授权免审的工具名集合 */
  sessionAllowedTools?: ReadonlySet<string>;
  /** 当用户选择 allow-session 时通知外部同步保存 */
  onSessionAllowTool?: (toolName: string) => void;
  /** 挂起等待用户审批决策的回调 */
  requestApproval?: (req: ToolApprovalRequest) => Promise<ApprovalDecision>;
  /** 透传给本地工具的工作区上下文 */
  workspaceRoot?: string;
  workspaceId?: string;
  conversationId?: string;
  kbIds?: string[];
  existingArtifacts?: () => readonly ArtifactItem[];
  onArtifactCreated?: (artifact: ArtifactItem) => void;
  onCheckpointCreated?: (checkpointId: string, filePath: string, diff: string) => void;
  onMemorySaved?: (entry: MemoryEntry) => void;
  onShellStarted?: (runId: string, command: string, cwd?: string) => void;
  onShellFinished?: (result: ShellExecResult) => void;
  /** 子代理跨 Provider 路由解析器：指定不同模型时独立解析 adapter 与 API Key */
  resolveSubagentTarget?: (modelId: string) => Promise<{
    provider: ProviderId;
    requestModel: string;
    apiKey: string;
    supportsThinking?: boolean;
  } | null>;
  /** 子代理递归深度（内部使用，上限 2） */
  subagentDepth?: number;
}

/** 单 turn 默认最多允许的 tool_use 循环轮数 */
export const MAX_TOOL_ROUNDS = 25;

/** 引擎允许配置的绝对循环上限 */
export const HARD_MAX_TOOL_ROUNDS = 50;

/** 子代理最大允许嵌套深度 */
export const MAX_SUBAGENT_DEPTH = 2;

export interface ToolApprovalEvaluation {
  action: 'allow' | 'deny' | 'ask';
  risk: ToolApprovalRisk;
  reason: string;
}

function normalizePathForCheck(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

function isPathInsideWorkspace(targetPath: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot || !targetPath) return false;
  const normRoot = normalizePathForCheck(workspaceRoot);
  const normTarget = normalizePathForCheck(targetPath);
  if (!normRoot || normTarget.includes('..')) return false;
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`);
}

function extractTargetPath(input: unknown): string | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  if (typeof record.path === 'string' && record.path.trim()) return record.path.trim();
  return undefined;
}

function buildApprovalPreview(toolName: string, input: unknown): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return `${toolName}()`;
  }
  const record = input as Record<string, unknown>;
  if (toolName === 'run_shell' && typeof record.command === 'string') {
    return `$ ${record.command}`;
  }
  if ((toolName === 'write_file' || toolName === 'edit_file') && typeof record.path === 'string') {
    return `${toolName} -> ${record.path}`;
  }
  const serialized = JSON.stringify(input);
  return serialized.length > 200 ? `${serialized.slice(0, 200)}…` : serialized;
}

/**
 * 评估一次工具调用在给定审批模式下应自动放行、直接拒绝还是请求用户审批。
 */
export function needsToolApproval(
  toolName: string,
  input: unknown,
  mode: ApprovalMode,
  sessionAllowed?: ReadonlySet<string>,
  workspaceRoot?: string,
): ToolApprovalEvaluation {
  const risk = getToolRisk(toolName);

  if (isReadOnlyTool(toolName)) {
    return { action: 'allow', risk: 'low', reason: '只读或展示类工具自动放行' };
  }

  if (mode === 'read-only') {
    return {
      action: 'deny',
      risk,
      reason: `当前会话处于只读模式（read-only），禁止执行工具 ${toolName}`,
    };
  }

  if (mode === 'full-auto') {
    return { action: 'allow', risk, reason: '全自动模式（full-auto）自动放行' };
  }

  if (sessionAllowed?.has(toolName)) {
    return { action: 'allow', risk, reason: `本会话已授权工具 ${toolName}` };
  }

  if (mode === 'workspace-auto') {
    if (toolName === 'memory_save') {
      return { action: 'allow', risk: 'low', reason: '工作区自动模式放行长期记忆写入' };
    }
    if (toolName === 'write_file' || toolName === 'edit_file') {
      const targetPath = extractTargetPath(input);
      if (targetPath && isPathInsideWorkspace(targetPath, workspaceRoot)) {
        return {
          action: 'allow',
          risk,
          reason: '目标文件位于当前工作区内（workspace-auto）自动放行',
        };
      }
      return {
        action: 'ask',
        risk: 'high',
        reason: `写入目标位于当前工作区外，需要人工确认（${toolName}）`,
      };
    }
    return {
      action: 'ask',
      risk,
      reason: `工具 ${toolName} 涉及命令或外部副作用，需要确认`,
    };
  }

  // ask 模式
  return {
    action: 'ask',
    risk,
    reason: `工具 ${toolName} 会修改本机状态或执行外部动作，等待人工审批`,
  };
}

function buildExecOptions(
  ctx: ChatTurnContext,
  toolUseId: string,
  messageId: string,
): ToolExecOptions {
  const opts: ToolExecOptions = { toolUseId };
  const hasExtended =
    ctx.workspaceRoot !== undefined ||
    ctx.workspaceId !== undefined ||
    ctx.conversationId !== undefined ||
    ctx.kbIds !== undefined ||
    ctx.existingArtifacts !== undefined ||
    ctx.onArtifactCreated !== undefined ||
    ctx.onCheckpointCreated !== undefined ||
    ctx.onMemorySaved !== undefined ||
    ctx.onShellStarted !== undefined ||
    ctx.onShellFinished !== undefined;

  if (!hasExtended) {
    return opts;
  }

  if (ctx.workspaceRoot !== undefined) opts.workspaceRoot = ctx.workspaceRoot;
  if (ctx.workspaceId !== undefined) opts.workspaceId = ctx.workspaceId;
  if (ctx.conversationId !== undefined) opts.conversationId = ctx.conversationId;
  opts.messageId = messageId;
  if (ctx.kbIds !== undefined) opts.kbIds = ctx.kbIds;
  if (ctx.existingArtifacts !== undefined) opts.existingArtifacts = ctx.existingArtifacts();
  if (ctx.onArtifactCreated !== undefined) opts.onArtifactCreated = ctx.onArtifactCreated;
  if (ctx.onCheckpointCreated !== undefined) opts.onCheckpointCreated = ctx.onCheckpointCreated;
  if (ctx.onMemorySaved !== undefined) opts.onMemorySaved = ctx.onMemorySaved;
  if (ctx.onShellStarted !== undefined) opts.onShellStarted = ctx.onShellStarted;
  if (ctx.onShellFinished !== undefined) opts.onShellFinished = ctx.onShellFinished;
  return opts;
}

/** 浏览器演示模式流式仿真器（仅当使用内置 demo key 且运行在非 Tauri 浏览器中时触发） */
async function* streamBrowserDemoResponse(
  req: AdapterRequest,
  signal: AbortSignal,
): AsyncIterable<AdapterEvent> {
  const lastUser = [...req.messages].reverse().find((m) => m.role === 'user');
  const promptText =
    typeof lastUser?.content === 'string'
      ? lastUser.content
      : Array.isArray(lastUser?.content)
        ? lastUser.content
            .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
            .map((b) => b.text)
            .join(' ')
        : '';

  const thinkingText = `正在浏览器演示模式下分析请求（模型：${req.model}）并整理结构化响应。`;
  const replyText = [
    `**[${req.model} · Browser Demo Preview]**`,
    '',
    `已收到你的指令：\`${promptText.slice(0, 120) || '（空消息）'}\``,
    '',
    '- 当前运行于纯浏览器预览降级模式，已自动加载工作区规则、知识库与长期记忆上下文。',
    '- 配置真实 Provider API Key 或在 Tauri 桌面端启动后，将直连对应模型与本地工具链。',
  ].join('\n');

  if (req.thinking) {
    yield { type: 'thinking_delta', thinking: thinkingText };
  }

  const chunkSize = 24;
  for (let i = 0; i < replyText.length; i += chunkSize) {
    if (signal.aborted) return;
    yield { type: 'text_delta', text: replyText.slice(i, i + chunkSize) };
    await new Promise((resolve) => setTimeout(resolve, 12));
  }

  yield {
    type: 'usage',
    usage: {
      input_tokens: Math.max(120, Math.ceil(promptText.length / 2)),
      output_tokens: Math.max(80, Math.ceil(replyText.length / 2)),
    },
  };
  yield { type: 'done', stopReason: 'end_turn' };
}

function mergeUsage(acc: Usage | null, next: Usage | null): Usage | null {
  if (!next) return acc;
  if (!acc) return { ...next };
  return {
    input_tokens: acc.input_tokens + next.input_tokens,
    output_tokens: acc.output_tokens + next.output_tokens,
    reasoning_tokens:
      acc.reasoning_tokens !== undefined || next.reasoning_tokens !== undefined
        ? (acc.reasoning_tokens ?? 0) + (next.reasoning_tokens ?? 0)
        : undefined,
    cache_read_input_tokens:
      acc.cache_read_input_tokens !== undefined || next.cache_read_input_tokens !== undefined
        ? (acc.cache_read_input_tokens ?? 0) + (next.cache_read_input_tokens ?? 0)
        : undefined,
    cache_creation_input_tokens:
      acc.cache_creation_input_tokens !== undefined || next.cache_creation_input_tokens !== undefined
        ? (acc.cache_creation_input_tokens ?? 0) + (next.cache_creation_input_tokens ?? 0)
        : undefined,
  };
}

/**
 * 跑一个 user turn(可能多轮 tool_use、工具审批与子代理调度)。
 */
export async function* runChatTurn(
  ctx: ChatTurnContext,
): AsyncGenerator<EngineEvent, void, void> {
  const useDemoStream =
    shouldUseBrowserFallback() && ctx.apiKey === BROWSER_DEMO_API_KEY;
  const adapter = useDemoStream
    ? null
    : (await import('@/lib/providers')).selectAdapter(ctx.provider);
  const maxRounds = Math.min(
    Math.max(1, ctx.maxRounds ?? MAX_TOOL_ROUNDS),
    HARD_MAX_TOOL_ROUNDS,
  );
  const localSessionAllowed = new Set<string>(ctx.sessionAllowedTools ?? []);
  const approvalGateEnabled =
    ctx.approvalMode !== undefined || ctx.requestApproval !== undefined;
  const effectiveApprovalMode: ApprovalMode = ctx.approvalMode ?? 'ask';

  let round = 0;
  let lastUsage: Usage | null = null;

  while (round < maxRounds) {
    round += 1;

    if (ctx.signal.aborted) {
      yield { type: 'aborted' };
      return;
    }

    const messageId = ctx.nextAssistantId();
    yield { type: 'turn_start', turn: round, messageId };

    // 历史消息 = store 最新 messages(过滤掉当前正在累积的 assistant 占位)
    const historyMessages = ctx.history().filter((m) => m.id !== messageId);

    // 拼 adapter 消息。tool_result 由 providers/messages 从历史 assistant content
    // 拆成独立 role=tool,保持 assistant(tool_use) -> tool(tool_result) 顺序。
    const messages = buildAdapterMessages(historyMessages, ctx.system);

    // 过滤空 assistant(无 text / tool_calls 的)
    const cleanMessages = messages.filter(
      (m) =>
        !(
          m.role === 'assistant' &&
          typeof m.content === 'string' &&
          !m.content &&
          (!m.tool_calls || m.tool_calls.length === 0)
        ),
    );

    const req: AdapterRequest = {
      model: ctx.model,
      system: ctx.system,
      messages: cleanMessages,
      tools: ctx.tools,
      thinking: ctx.thinking,
      max_tokens: ctx.maxTokens,
    };

    const collected: ContentBlock[] = [];
    let usage: Usage | null = null;
    let streamDone = false;

    try {
      const sdkStream = useDemoStream
        ? streamBrowserDemoResponse(req, ctx.signal)
        : adapter!.stream(req, ctx.apiKey, ctx.signal);
      for await (const ev of sdkStream) {
        switch (ev.type) {
          case 'text_delta': {
            const last = collected[collected.length - 1];
            if (last && last.type === 'text') {
              last.text += ev.text;
            } else {
              collected.push({ type: 'text', text: ev.text });
            }
            yield { type: 'text_delta', messageId, text: ev.text };
            break;
          }
          case 'thinking_delta': {
            const last = collected[collected.length - 1];
            if (last && last.type === 'thinking') {
              last.thinking += ev.thinking;
            } else {
              collected.push({ type: 'thinking', thinking: ev.thinking });
            }
            yield { type: 'thinking_delta', messageId, thinking: ev.thinking };
            break;
          }
          case 'thinking_signature_delta': {
            const last = collected[collected.length - 1];
            if (last && last.type === 'thinking') {
              last.signature = (last.signature ?? '') + ev.signature;
            } else {
              collected.push({ type: 'thinking', thinking: '', signature: ev.signature });
            }
            yield { type: 'thinking_signature_delta', messageId, signature: ev.signature };
            break;
          }
          case 'redacted_thinking': {
            collected.push({ type: 'redacted_thinking', data: ev.data });
            yield { type: 'redacted_thinking', messageId, data: ev.data };
            break;
          }
          case 'tool_use_start': {
            collected.push({ type: 'tool_use', id: ev.id, name: ev.name, input: {} });
            yield { type: 'tool_use_start', messageId, id: ev.id, name: ev.name };
            break;
          }
          case 'tool_use_delta': {
            const tu = collected.find(
              (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
                b.type === 'tool_use' && b.id === ev.id,
            );
            if (tu) {
              const acc = tu.input as { __raw?: string };
              acc.__raw = (acc.__raw ?? '') + ev.input_delta;
            }
            yield {
              type: 'tool_use_delta',
              messageId,
              id: ev.id,
              inputDelta: ev.input_delta,
            };
            break;
          }
          case 'tool_use_end': {
            const tu = collected.find(
              (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
                b.type === 'tool_use' && b.id === ev.id,
            );
            if (tu) tu.input = ev.input;
            yield { type: 'tool_use_end', messageId, id: ev.id, input: ev.input };
            break;
          }
          case 'usage': {
            usage = mergeStreamUsage(usage, ev.usage);
            break;
          }
          case 'done': {
            void ev.stopReason;
            streamDone = true;
            break;
          }
          case 'error': {
            yield {
              type: 'error',
              message: ev.error.message,
              recoverable: true,
            };
            return;
          }
        }
        if (streamDone) break;
      }
    } catch (err) {
      if (ctx.signal.aborted) {
        yield { type: 'aborted' };
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      yield { type: 'error', message: msg, recoverable: true };
      return;
    }

    if (ctx.signal.aborted) {
      yield { type: 'aborted' };
      return;
    }

    // 防御底层 IPC / 网关空流：既未收到 done 事件、也未产出任何内容或用量时，
    // 明确按可恢复错误上报，避免静默落库并展示空白的「(空消息)」气泡。
    if (collected.length === 0 && !streamDone && !usage) {
      yield {
        type: 'error',
        message: '模型流未返回任何有效事件（连接或流式通道提前结束），请重试或检查模型配置。',
        recoverable: true,
      };
      return;
    }

    lastUsage = usage;
    yield { type: 'turn_done', turn: round, messageId, usage };

    // 检查 tool_use
    const toolUses = collected.filter(
      (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
    );

    if (toolUses.length === 0) {
      break;
    }

    for (const tu of toolUses) {
      if (ctx.signal.aborted) {
        yield { type: 'aborted' };
        return;
      }

      // 1. 原生子代理分派 (`spawn_subagent`)
      if (tu.name === 'spawn_subagent') {
        const depth = ctx.subagentDepth ?? 0;
        if (depth >= MAX_SUBAGENT_DEPTH) {
          yield {
            type: 'tool_result',
            toolUseId: tu.id,
            content: `子代理递归深度已达上限 (${MAX_SUBAGENT_DEPTH})，请在当前上下文直接完成任务。`,
            isError: true,
          };
          continue;
        }

        const raw =
          tu.input && typeof tu.input === 'object' && !Array.isArray(tu.input)
            ? (tu.input as Record<string, unknown>)
            : {};
        const task = typeof raw.task === 'string' ? raw.task.trim() : '';
        const role = typeof raw.role === 'string' ? raw.role.trim() : undefined;
        const subModel =
          typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : ctx.model;
        const subMaxRounds =
          typeof raw.max_rounds === 'number' && Number.isFinite(raw.max_rounds)
            ? Math.min(Math.max(1, Math.floor(raw.max_rounds)), 12)
            : 8;

        if (!task) {
          yield {
            type: 'tool_result',
            toolUseId: tu.id,
            content: 'spawn_subagent 缺少有效的 task 描述',
            isError: true,
          };
          continue;
        }

        let subProvider: ProviderId = ctx.provider;
        let subRequestModel = subModel;
        let subApiKey = ctx.apiKey;
        let subThinking = ctx.thinking;

        if (subModel !== ctx.model && ctx.resolveSubagentTarget) {
          try {
            const resolvedSub = await ctx.resolveSubagentTarget(subModel);
            if (!resolvedSub) {
              yield {
                type: 'tool_result',
                toolUseId: tu.id,
                content: `spawn_subagent 无法路由目标模型: ${subModel}（未配置可用 Provider 或已禁用）`,
                isError: true,
              };
              continue;
            }
            subProvider = resolvedSub.provider;
            subRequestModel = resolvedSub.requestModel;
            subApiKey = resolvedSub.apiKey;
            subThinking =
              ctx.thinking && resolvedSub.supportsThinking !== false ? ctx.thinking : null;
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            yield {
              type: 'tool_result',
              toolUseId: tu.id,
              content: `spawn_subagent 路由目标模型 ${subModel} 失败: ${errMsg}`,
              isError: true,
            };
            continue;
          }
        }

        const subagentId = `sub_${uuid().slice(0, 8)}`;
        yield {
          type: 'subagent_start',
          toolUseId: tu.id,
          subagentId,
          task,
          role,
          model: subRequestModel,
        };
        yield { type: 'tool_executing', toolUseId: tu.id, name: tu.name };

        const subHistory: ChatMessage[] = [
          {
            id: `${subagentId}_u1`,
            role: 'user',
            content: [{ type: 'text', text: task }],
            createdAt: now(),
          },
        ];
        const subTools =
          depth + 1 >= MAX_SUBAGENT_DEPTH
            ? ctx.tools.filter((t) => t.name !== 'spawn_subagent')
            : ctx.tools;
        const subSystem = [
          ctx.system,
          role ? `你当前以子代理角色执行任务：${role}` : '你是一个专注执行子任务的自主子代理。',
          '请直接给出结构化结论、发现的关键事实与可执行建议。',
        ]
          .filter(Boolean)
          .join('\n\n');

        let subCounter = 0;
        let activeSubAssistant: ChatMessage | null = null;
        let subTurns = 0;
        let subUsage: Usage | null = null;
        let subError: string | null = null;

        const subGen = runChatTurn({
          ...ctx,
          provider: subProvider,
          apiKey: subApiKey,
          model: subRequestModel,
          thinking: subThinking,
          maxTokens: resolveMaxTokens(subProvider, subThinking),
          system: subSystem,
          tools: subTools,
          maxRounds: subMaxRounds,
          subagentDepth: depth + 1,
          sessionAllowedTools: localSessionAllowed,
          history: () => subHistory,
          nextAssistantId: () => `${subagentId}_a_${++subCounter}`,
        });

        for await (const subEv of subGen) {
          switch (subEv.type) {
            case 'turn_start': {
              activeSubAssistant = {
                id: subEv.messageId,
                role: 'assistant',
                content: [],
                createdAt: now(),
              };
              subHistory.push(activeSubAssistant);
              break;
            }
            case 'text_delta': {
              if (!activeSubAssistant) break;
              const last = activeSubAssistant.content[activeSubAssistant.content.length - 1];
              if (last && last.type === 'text') {
                last.text += subEv.text;
              } else {
                activeSubAssistant.content.push({ type: 'text', text: subEv.text });
              }
              break;
            }
            case 'thinking_delta': {
              if (!activeSubAssistant) break;
              const last = activeSubAssistant.content[activeSubAssistant.content.length - 1];
              if (last && last.type === 'thinking') {
                last.thinking += subEv.thinking;
              } else {
                activeSubAssistant.content.push({ type: 'thinking', thinking: subEv.thinking });
              }
              break;
            }
            case 'thinking_signature_delta': {
              if (!activeSubAssistant) break;
              const last = activeSubAssistant.content[activeSubAssistant.content.length - 1];
              if (last && last.type === 'thinking') {
                last.signature = (last.signature ?? '') + subEv.signature;
              } else {
                activeSubAssistant.content.push({
                  type: 'thinking',
                  thinking: '',
                  signature: subEv.signature,
                });
              }
              break;
            }
            case 'redacted_thinking': {
              activeSubAssistant?.content.push({
                type: 'redacted_thinking',
                data: subEv.data,
              });
              break;
            }
            case 'tool_use_start': {
              activeSubAssistant?.content.push({
                type: 'tool_use',
                id: subEv.id,
                name: subEv.name,
                input: {},
              });
              break;
            }
            case 'tool_use_end': {
              if (!activeSubAssistant) break;
              const target = activeSubAssistant.content.find(
                (b): b is Extract<ContentBlock, { type: 'tool_use' }> =>
                  b.type === 'tool_use' && b.id === subEv.id,
              );
              if (target) target.input = subEv.input;
              break;
            }
            case 'tool_result': {
              activeSubAssistant?.content.push({
                type: 'tool_result',
                tool_use_id: subEv.toolUseId,
                content: subEv.content,
                is_error: subEv.isError,
              });
              break;
            }
            case 'turn_done': {
              subTurns = subEv.turn;
              subUsage = mergeUsage(subUsage, subEv.usage);
              break;
            }
            case 'tool_approval_required':
            case 'tool_approval_resolved': {
              // 透传子代理触发的审批事件给主 UI
              yield subEv;
              break;
            }
            case 'error': {
              subError = subEv.message;
              break;
            }
            case 'aborted': {
              subError = '子代理任务已中止';
              break;
            }
          }
        }

        const summary = subError
          ? `子代理执行失败: ${subError}`
          : subHistory
              .filter((m) => m.role === 'assistant')
              .map((m) =>
                m.content
                  .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
                  .map((b) => b.text)
                  .join(''),
              )
              .filter((t) => t.trim().length > 0)
              .join('\n\n') || '(子代理未输出文本摘要)';

        const ok = !subError;
        yield {
          type: 'subagent_done',
          toolUseId: tu.id,
          subagentId,
          ok,
          summary,
          turns: subTurns,
          usage: subUsage,
        };
        yield {
          type: 'tool_result',
          toolUseId: tu.id,
          content: JSON.stringify(
            { subagentId, role: role ?? 'subagent', model: subModel, turns: subTurns, summary },
            null,
            2,
          ),
          isError: !ok,
        };
        continue;
      }

      // 2. 工具审批门禁
      if (approvalGateEnabled) {
        const evalResult = needsToolApproval(
          tu.name,
          tu.input,
          effectiveApprovalMode,
          localSessionAllowed,
          ctx.workspaceRoot,
        );

        if (evalResult.action === 'deny') {
          const reqId = `apr_${uuid().slice(0, 8)}`;
          yield {
            type: 'tool_approval_resolved',
            requestId: reqId,
            toolUseId: tu.id,
            toolName: tu.name,
            decision: 'deny',
          };
          yield {
            type: 'tool_result',
            toolUseId: tu.id,
            content: evalResult.reason,
            isError: true,
          };
          continue;
        }

        if (evalResult.action === 'ask') {
          const approvalRequest: ToolApprovalRequest = {
            id: `apr_${uuid().slice(0, 8)}`,
            toolUseId: tu.id,
            toolName: tu.name,
            input: tu.input,
            risk: evalResult.risk,
            reason: evalResult.reason,
            preview: buildApprovalPreview(tu.name, tu.input),
            createdAt: now(),
          };
          yield { type: 'tool_approval_required', request: approvalRequest };

          const decision: ApprovalDecision = ctx.requestApproval
            ? await ctx.requestApproval(approvalRequest)
            : 'deny';

          yield {
            type: 'tool_approval_resolved',
            requestId: approvalRequest.id,
            toolUseId: tu.id,
            toolName: tu.name,
            decision,
          };

          if (ctx.signal.aborted) {
            yield { type: 'aborted' };
            return;
          }

          if (decision === 'deny') {
            yield {
              type: 'tool_result',
              toolUseId: tu.id,
              content: `用户已拒绝执行工具 ${tu.name}`,
              isError: true,
            };
            continue;
          }

          if (decision === 'allow-session') {
            localSessionAllowed.add(tu.name);
            ctx.onSessionAllowTool?.(tu.name);
          }
        }
      }

      // 3. 执行工具
      yield { type: 'tool_executing', toolUseId: tu.id, name: tu.name };
      try {
        const execOpts = buildExecOptions(ctx, tu.id, messageId);
        const r = await executeTool(tu.name, tu.input, execOpts);
        yield {
          type: 'tool_result',
          toolUseId: tu.id,
          content: r.content,
          isError: !r.ok,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        yield {
          type: 'tool_result',
          toolUseId: tu.id,
          content: msg,
          isError: true,
        };
      }
    }
  }

  yield { type: 'final_done', totalTurns: round, lastUsage };
}

/**
 * 工具函数:把"事件流"在流式过程中产生的 assistant content,序列化为可落库形式。
 * 使用方在 `turn_done` 时调用,落库前统一。
 */
export function serializeAssistantContent(
  blocks: readonly ContentBlock[],
): {
  content: string;
  thinking: string | null;
  toolCalls: string | null;
  toolResults: string | null;
} {
  const toolCallsList = blocks.filter((b) => b.type === 'tool_use');
  const toolResultsList = blocks.filter((b) => b.type === 'tool_result');
  return {
    content: JSON.stringify(blocks),
    thinking:
      blocks
        .filter((b): b is Extract<ContentBlock, { type: 'thinking' }> => b.type === 'thinking')
        .map((b) => b.thinking)
        .join('\n\n') || null,
    toolCalls: toolCallsList.length > 0 ? JSON.stringify(toolCallsList) : null,
    toolResults: toolResultsList.length > 0 ? JSON.stringify(toolResultsList) : null,
  };
}

/**
 * 工具函数:resolveAnthropicMaxTokens 的封装 + 通用 maxTokens fallback。
 * 抽到 engine 里避免 useChat 重复 import。
 */
export function resolveMaxTokens(
  provider: ProviderId,
  thinking: { budget_tokens: number } | null,
): number {
  return provider === 'anthropic' ? resolveAnthropicMaxTokens(thinking) : 8192;
}
