/**
 * Provider Adapter 抽象 (v1.1+)
 *
 * 所有 provider 通过统一接口 `ProviderAdapter.stream()` 暴露流式事件。
 * useChat 不感知 SDK / SSE 协议差异,只处理归一化的 `AdapterEvent`。
 */

import type { ProviderId } from '@/types/providers';
import type { ToolDefinition } from '@/types/tool';
import type { ContentBlock, Usage } from '@/types/claude';

/** 助手历史思考块（用于 Anthropic Extended Thinking 多轮原样回传） */
export type AdapterThinkingBlock =
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'redacted_thinking'; data: string };

/** Adapter 内部的归一化消息。adapter 负责转各 provider 协议。 */
export interface AdapterMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 纯文本或 ContentBlock[];tool 角色时通常为 string */
  content: string | ContentBlock[];
  /** 工具结果 ID,仅 role === 'tool' 时存在 */
  tool_call_id?: string;
  /** 工具结果是否为错误,仅 role === 'tool' 时存在 */
  is_error?: boolean;
  /** 助手原始推理内容（DeepSeek / Qwen / Kimi / MiniMax OAI 多轮 tool_calls 回传） */
  reasoning_content?: string;
  /** 助手思考块列表（含 signature / redacted_thinking，Anthropic 多轮 tool_use 原样回传） */
  thinkingBlocks?: AdapterThinkingBlock[];
  /** 助手发起的工具调用(OAI 风格,Anthropic adapter 内部转 tool_use) */
  tool_calls?: Array<{
    id: string;
    name: string;
    /** 已解析为对象的参数(OAI 协议在 wire 上是 JSON 字符串,adapter 内部解析) */
    arguments: unknown;
  }>;
}

export interface AdapterRequest {
  model: string;
  system?: string;
  messages: AdapterMessage[];
  tools?: ToolDefinition[];
  /** Anthropic thinking / DeepSeek reasoning / OpenAI o1 reasoning 预算 */
  thinking?: { budget_tokens: number } | null;
  max_tokens: number;
}

/**
 * 归一化的流式事件。所有 provider 都映射到统一事件集。
 * - text_delta: 普通文本
 * - thinking_delta: 扩展思考 / reasoning
 * - thinking_signature_delta: Anthropic thinking 签名增量（用于多轮校验）
 * - redacted_thinking: Anthropic 脱敏思考块（必须原样保留回传）
 * - tool_use_start / delta / end: 工具调用三段式
 * - usage: token 统计
 * - done: 流结束
 * - error: 错误
 */
export type AdapterEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; thinking: string }
  | { type: 'thinking_signature_delta'; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_use_start'; id: string; name: string }
  | { type: 'tool_use_delta'; id: string; input_delta: string }
  | { type: 'tool_use_end'; id: string; input: unknown }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: string | null }
  | { type: 'error'; error: Error };

function pickPositiveOrFallback(
  prev: number | undefined,
  next: number | undefined,
): number | undefined {
  if (typeof next === 'number' && Number.isFinite(next) && next > 0) return next;
  if (typeof prev === 'number' && Number.isFinite(prev) && prev > 0) return prev;
  if (typeof next === 'number' && Number.isFinite(next)) return next;
  if (typeof prev === 'number' && Number.isFinite(prev)) return prev;
  return undefined;
}

/**
 * 合并同一轮流式响应中的多次 `usage` 事件（例如 Anthropic `message_start` + `message_delta`）：
 * 保证已捕获的正数 `input_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`
 * 与 `reasoning_tokens` 不会被后续增量事件中的 `0` 或 `undefined` 覆盖清零。
 */
export function mergeStreamUsage(
  prev: Usage | null | undefined,
  next: Usage | null | undefined,
): Usage | null {
  if (!next) return prev ? { ...prev } : null;
  if (!prev) return { ...next };

  const inputTokens = pickPositiveOrFallback(prev.input_tokens, next.input_tokens) ?? 0;
  const outputTokens = pickPositiveOrFallback(prev.output_tokens, next.output_tokens) ?? 0;
  const reasoningTokens = pickPositiveOrFallback(prev.reasoning_tokens, next.reasoning_tokens);
  const cacheRead = pickPositiveOrFallback(
    prev.cache_read_input_tokens,
    next.cache_read_input_tokens,
  );
  const cacheCreation = pickPositiveOrFallback(
    prev.cache_creation_input_tokens,
    next.cache_creation_input_tokens,
  );

  const merged: Usage = {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
  };
  if (reasoningTokens !== undefined) merged.reasoning_tokens = reasoningTokens;
  if (cacheRead !== undefined) merged.cache_read_input_tokens = cacheRead;
  if (cacheCreation !== undefined) merged.cache_creation_input_tokens = cacheCreation;
  if (prev.raw || next.raw) {
    merged.raw = { ...(prev.raw ?? {}), ...(next.raw ?? {}) };
  }
  return merged;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly baseUrl: string;
  readonly capabilities: { thinking: boolean; tools: boolean; system: boolean };
  /** 校验 key 合法性(返回 ok 或具体 reason) */
  validateKey(key: string): { ok: true } | { ok: false; reason: string };
  /** 脱敏预览(显示前缀 + 后 4 位) */
  previewKey(key: string): string;
  /**
   * 发起流式请求。
   * - 抛错:仅当入参校验或 fetch init 失败等同步错误
   * - 流式过程中产生的错误通过 `{ type: 'error', error }` 事件返回
   * - 必须支持 AbortSignal 取消
   */
  stream(req: AdapterRequest, apiKey: string, signal: AbortSignal): AsyncIterable<AdapterEvent>;
}

/** Anthropic 强制 max_tokens > budget_tokens；未开思考时优先遵循调用方请求的 max_tokens。 */
export function resolveAnthropicMaxTokens(
  thinking?: { budget_tokens: number } | null,
  requestedMaxTokens?: number,
): number {
  const validRequested =
    typeof requestedMaxTokens === 'number' &&
    Number.isFinite(requestedMaxTokens) &&
    requestedMaxTokens > 0
      ? Math.floor(requestedMaxTokens)
      : undefined;
  if (!thinking) return validRequested ?? 8192;
  return Math.max(
    validRequested ?? 0,
    thinking.budget_tokens * 2,
    thinking.budget_tokens + 1024,
    4096,
  );
}
