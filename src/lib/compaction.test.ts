import { describe, expect, it } from 'vitest';

import {
  buildCompactionPrompt,
  createCompactedHistoryMessage,
  estimateConversationTokens,
  estimateTextTokens,
  getContextUsageSummary,
} from '@/lib/compaction';
import type { ChatMessage } from '@/types/claude';

describe('lib/compaction', () => {
  it('区分中英文文本长度估算 token', () => {
    expect(estimateTextTokens('')).toBe(0);
    const ascii = estimateTextTokens('hello world '.repeat(20));
    const cjk = estimateTextTokens('这是一段中文测试文本'.repeat(20));
    expect(ascii).toBeGreaterThan(40);
    expect(cjk).toBeGreaterThan(100);
  });

  it('图片块计入多模态 token 预算，thinking 块不占后续历史上下文', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: [
          { type: 'text', text: '看看截图' },
          {
            type: 'image',
            mime_type: 'image/png',
            data_url: 'data:image/png;base64,AAAA',
            name: 'screen.png',
          },
        ],
        createdAt: 1,
      },
      {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '很长的思考过程'.repeat(100) },
          { type: 'text', text: 'OK' },
        ],
        createdAt: 2,
      },
    ];
    const total = estimateConversationTokens(messages);
    expect(total).toBeGreaterThanOrEqual(1000);
    expect(total).toBeLessThan(1200);
  });

  it('getContextUsageSummary 在高占比时建议执行 /compact', () => {
    const hugeText = 'a'.repeat(220_000); // ~55k tokens out of deepseek 64k window (> 72%)
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: hugeText }], createdAt: 1 },
    ];
    const summary = getContextUsageSummary(messages, 'deepseek-chat');
    expect(summary.maxContextTokens).toBe(64_000);
    expect(summary.usagePercent).toBeGreaterThan(72);
    expect(summary.shouldRecommendCompact).toBe(true);
    expect(summary.formattedLabel).toContain('/ 64k');
  });

  it('buildCompactionPrompt 保留文本、工具调用与额外聚焦指令', () => {
    const messages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: [{ type: 'text', text: '修改 chat-engine.ts' }], createdAt: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 't1', name: 'edit_file', input: { path: 'src/lib/chat-engine.ts' } },
          { type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false },
          { type: 'text', text: '已完成修改' },
        ],
        createdAt: 2,
      },
    ];
    const prompt = buildCompactionPrompt(messages, '重点保留审批逻辑');
    expect(prompt).toContain('重点保留审批逻辑');
    expect(prompt).toContain('edit_file');
    expect(prompt).toContain('已完成修改');
  });

  it('createCompactedHistoryMessage 生成带压缩数量标记的根消息', () => {
    const msg = createCompactedHistoryMessage('核心摘要内容', 14);
    expect(msg.parentId).toBeNull();
    expect(msg.role).toBe('assistant');
    expect(msg.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('14'),
    });
  });
});
