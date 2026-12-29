/**
 * ChatMessage ↔ AdapterMessage 转换 (provider-agnostic)
 *
 * 前端 `ChatMessage` 维持当前 `ContentBlock[]` 形态,不做破坏性改动。
 * 此模块负责把 ChatMessage 序列化成 AdapterMessage,各 adapter 内部再转各 provider 协议。
 */

import type { ChatMessage, ContentBlock } from '@/types/claude';
import type { AdapterMessage, AdapterThinkingBlock } from '@/lib/providers/types';

/** 把 ContentBlock[] 序列化成 AdapterMessage (单条 user/assistant) */
export function chatMessageToAdapter(m: ChatMessage): AdapterMessage[] {
  if (m.role === 'user') {
    // tool_result 在 Anthropic 是 user turn 内容;在 OAI 兼容是 role='tool' 单独 message
    // 这里拆开,交给 adapter 决定合并
    const toolResults = m.content.filter(
      (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
    );
    const textBlocks = m.content.filter(
      (b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text',
    );
    const imageBlocks = m.content.filter(
      (b): b is Extract<ContentBlock, { type: 'image' }> => b.type === 'image',
    );

    const result: AdapterMessage[] = [];

    // 若包含图片多模态块，保留结构化 ContentBlock[] 供各 vision adapter 转换；
    // 纯文本场景保持 string 形态以兼容既有协议与单测。
    if (imageBlocks.length > 0) {
      const multimodalBlocks: ContentBlock[] = m.content.filter(
        (b): b is Extract<ContentBlock, { type: 'text' | 'image' }> =>
          b.type === 'text' || b.type === 'image',
      );
      result.push({ role: 'user', content: multimodalBlocks });
    } else if (textBlocks.length > 0) {
      const text = textBlocks.map((b) => b.text).join('');
      result.push({ role: 'user', content: text });
    }

    // 每个 tool_result 拆成独立 tool 消息(OAI 协议需要),Anthropic adapter 会合回 user turn
    for (const tr of toolResults) {
      result.push({
        role: 'tool',
        content: tr.content,
        tool_call_id: tr.tool_use_id,
        ...(tr.is_error !== undefined ? { is_error: tr.is_error } : {}),
      });
    }

    return result;
  }

  // assistant: 保留 thinking / redacted_thinking 供多轮 tool_calls 与 Anthropic Extended Thinking 回传；
  // 把 tool_use 转成 tool_calls，把同条消息里的 tool_result 拆成独立 tool 消息。
  const text = m.content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('');

  const thinkingBlocks: AdapterThinkingBlock[] = [];
  const reasoningParts: string[] = [];
  for (const b of m.content) {
    if (b.type === 'thinking') {
      if (b.thinking) reasoningParts.push(b.thinking);
      thinkingBlocks.push({
        type: 'thinking',
        thinking: b.thinking,
        ...(b.signature ? { signature: b.signature } : {}),
      });
    } else if (b.type === 'redacted_thinking') {
      thinkingBlocks.push({
        type: 'redacted_thinking',
        data: b.data,
      });
    }
  }
  const reasoningContent = reasoningParts.join('\n\n');

  const toolUses = m.content.filter(
    (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
  );
  const toolResults = m.content.filter(
    (b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result',
  );

  const assistantMsg: AdapterMessage = {
    role: 'assistant',
    content: text,
    tool_calls: toolUses.map((tu) => ({
      id: tu.id,
      name: tu.name,
      arguments: tu.input,
    })),
  };
  if (reasoningContent) {
    assistantMsg.reasoning_content = reasoningContent;
  }
  if (thinkingBlocks.length > 0) {
    assistantMsg.thinkingBlocks = thinkingBlocks;
  }

  const result: AdapterMessage[] = [assistantMsg];

  for (const tr of toolResults) {
    result.push({
      role: 'tool',
      content: tr.content,
      tool_call_id: tr.tool_use_id,
      ...(tr.is_error !== undefined ? { is_error: tr.is_error } : {}),
    });
  }

  return result;
}

/**
 * 把 ChatMessage[] 拼成 AdapterMessage[],处理 system prompt。
 * - system: 取第一个非空 system_prompt(或最近一次)
 * - 历史 messages: 按时间顺序展开
 */
export function buildAdapterMessages(
  history: ChatMessage[],
  systemPrompt?: string,
): AdapterMessage[] {
  const out: AdapterMessage[] = [];
  if (systemPrompt && systemPrompt.trim()) {
    out.push({ role: 'system', content: systemPrompt });
  }
  for (const m of history) {
    out.push(...chatMessageToAdapter(m));
  }
  return out;
}
