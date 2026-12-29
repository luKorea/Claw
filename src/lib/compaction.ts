/**
 * 上下文容量估算与 `/compact` 压缩提示构造器 (Claw 2.0)
 *
 * - 区分 CJK 与拉丁/代码字符密度估算 token 数，并对图片块追加多模态预算。
 * - 提供格式化百分比、压缩建议阈值及结构化 `/compact` 摘要 prompt。
 */

import { getModelInfo, migrateLegacyModelId, parseCustomModelId } from '@/types/providers';
import type { ChatMessage, ContentBlock } from '@/types/claude';
import { now, uuid } from '@/lib/utils';

const DEFAULT_CONTEXT_LIMIT = 128_000;
const IMAGE_BLOCK_TOKEN_ESTIMATE = 1_000;
const COMPACT_RECOMMEND_THRESHOLD = 0.72;

export interface ContextUsageSummary {
  estimatedTokens: number;
  maxContextTokens: number;
  usageRatio: number;
  usagePercent: number;
  formattedLabel: string;
  shouldRecommendCompact: boolean;
}

/** 粗略估算文本 token 数量（中文约 1.5 字/token，ASCII/代码约 4 字符/token）。 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

/** 估算单个 ContentBlock 占用的上下文 token。 */
export function estimateContentBlockTokens(block: ContentBlock): number {
  switch (block.type) {
    case 'text':
      return estimateTextTokens(block.text);
    case 'thinking':
    case 'redacted_thinking':
      // thinking 不随后续历史发回模型，仅记极小元数据开销
      return 0;
    case 'tool_use':
      return estimateTextTokens(block.name) + estimateTextTokens(JSON.stringify(block.input ?? {})) + 16;
    case 'tool_result':
      return estimateTextTokens(block.content) + 12;
    case 'image':
      return IMAGE_BLOCK_TOKEN_ESTIMATE;
  }
}

/** 估算单条消息占用的上下文 token。 */
export function estimateMessageTokens(message: ChatMessage): number {
  let total = 6; // role & framing overhead
  for (const block of message.content) {
    total += estimateContentBlockTokens(block);
  }
  return total;
}

/** 估算整段对话（含 system prompt）的上下文 token 总量。 */
export function estimateConversationTokens(
  messages: readonly ChatMessage[],
  systemPrompt?: string,
): number {
  let total = systemPrompt ? estimateTextTokens(systemPrompt) + 12 : 0;
  for (const msg of messages) {
    total += estimateMessageTokens(msg);
  }
  return total;
}

/** 查询模型最大上下文窗口（支持 `custom-model:*` 拆解与主流模型家族窗口表，未知默认 128k）。 */
export function getModelContextLimit(modelId: string): number {
  const parsed = parseCustomModelId(modelId);
  const raw = migrateLegacyModelId((parsed ? parsed.rawModelId : modelId).trim());
  if (!raw) return DEFAULT_CONTEXT_LIMIT;

  const staticLimit = getModelInfo(raw)?.maxContextTokens;
  if (staticLimit) return staticLimit;

  const lower = raw.toLowerCase();
  if (lower.includes('gpt-4.1')) return 1_047_576;
  if (lower.includes('gemini-1.5') || lower.includes('gemini-2') || lower.includes('gemini-3')) {
    return 1_000_000;
  }
  if (lower.includes('gpt-5')) return 400_000;
  if (lower.includes('kimi-k2') || lower.includes('kimi-k3')) return 256_000;
  if (lower.includes('claude-')) return 200_000;
  if (/(?:^|\/)o[134](?:[-_.]|$)/.test(lower)) return 200_000;
  if (lower.includes('deepseek-v4')) return 128_000;
  if (lower.includes('deepseek')) return 64_000;
  if (
    lower.includes('qwen') ||
    lower.includes('qwq') ||
    lower.includes('glm') ||
    lower.includes('doubao') ||
    lower.includes('minimax') ||
    lower.includes('gpt-4o')
  ) {
    return 128_000;
  }
  return DEFAULT_CONTEXT_LIMIT;
}

/** 计算并格式化当前上下文占用率。 */
export function getContextUsageSummary(
  messages: readonly ChatMessage[],
  modelId: string,
  systemPrompt?: string,
): ContextUsageSummary {
  const estimatedTokens = estimateConversationTokens(messages, systemPrompt);
  const maxContextTokens = getModelContextLimit(modelId);
  const usageRatio = maxContextTokens > 0 ? estimatedTokens / maxContextTokens : 0;
  const usagePercent = Math.min(100, Math.round(usageRatio * 1000) / 10);

  return {
    estimatedTokens,
    maxContextTokens,
    usageRatio,
    usagePercent,
    formattedLabel: `${formatCompactTokens(estimatedTokens)} / ${formatCompactTokens(maxContextTokens)} (${usagePercent.toFixed(usagePercent >= 10 ? 0 : 1)}%)`,
    shouldRecommendCompact: usageRatio >= COMPACT_RECOMMEND_THRESHOLD,
  };
}

/** 将 token 数格式化为 1.2k / 128k 简写。 */
export function formatCompactTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens);
  if (tokens < 10_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return `${Math.round(tokens / 1_000)}k`;
}

function serializeMessageForCompaction(m: ChatMessage): string {
  const parts: string[] = [];
  for (const block of m.content) {
    if (block.type === 'text' && block.text.trim()) {
      parts.push(block.text.trim());
    } else if (block.type === 'tool_use') {
      parts.push(`[Tool Call: ${block.name}(${JSON.stringify(block.input ?? {}).slice(0, 240)})]`);
    } else if (block.type === 'tool_result') {
      parts.push(
        `[Tool Result${block.is_error ? ' ERROR' : ''}: ${block.content.slice(0, 400)}]`,
      );
    } else if (block.type === 'image') {
      parts.push(`[Image: ${block.name ?? block.mime_type}]`);
    }
  }
  return `### ${m.role.toUpperCase()}\n${parts.join('\n')}`;
}

/** 构造 `/compact` 压缩摘要提示词，确保保留关键工程事实与待办状态。 */
export function buildCompactionPrompt(
  messages: readonly ChatMessage[],
  focusInstruction?: string,
): string {
  const transcript = messages
    .map(serializeMessageForCompaction)
    .filter((line) => line.trim().length > 0)
    .join('\n\n');

  const focusNote = focusInstruction?.trim()
    ? `\n额外聚焦要求：${focusInstruction.trim()}\n`
    : '';

  return [
    '请将以下对话历史压缩为一份高密度、可直接接续工作的交接摘要（保留精准文件路径、函数/符号名、已定架构决策、已修改的文件、关键报错与尚未完成的待办项；不要编造未发生过的操作）：',
    focusNote,
    '输出结构：',
    '1. 核心目标与当前阶段',
    '2. 已确认的技术决策与约束',
    '3. 涉及文件与已完成变更',
    '4. 未解决问题与下一步行动',
    '',
    '<conversation_history>',
    transcript,
    '</conversation_history>',
  ].join('\n');
}

/** 将压缩摘要包装成新的会话上下文起点消息。 */
export function createCompactedHistoryMessage(
  summary: string,
  compactedCount: number,
): ChatMessage {
  return {
    id: uuid(),
    parentId: null,
    role: 'assistant',
    content: [
      {
        type: 'text',
        text: `> **[Context Compacted · 已压缩前 ${compactedCount} 条历史消息]**\n\n${summary.trim()}`,
      },
    ],
    createdAt: now(),
  };
}
