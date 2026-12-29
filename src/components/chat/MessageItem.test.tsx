import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MessageItem } from '@/components/chat/MessageItem';
import type { ChatMessage } from '@/types/claude';

function makeMessage(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    role: 'user',
    content: [{ type: 'text', text: 'hello' }],
    createdAt: 0,
    ...overrides,
  };
}

describe('MessageItem', () => {
  it('用户消息右对齐柔和胶囊，且不渲染多余的「你」标签噪点', () => {
    const { container } = render(<MessageItem message={makeMessage({ role: 'user' })} />);
    const row = container.querySelector('[data-role="user"]');
    expect(row).not.toBeNull();
    expect(row).toHaveClass('items-end');
    expect(screen.queryByText('你')).not.toBeInTheDocument();

    const text = screen.getByText('hello');
    const bubble = text.closest('.rounded-2xl');
    expect(bubble).not.toBeNull();
    expect(bubble).toHaveClass('rounded-br-sm');
  });

  it('助手消息直接铺陈在统一 bg-background 画布上，无割裂灰底块', () => {
    const { container } = render(
      <MessageItem
        message={makeMessage({
          role: 'assistant',
          model: 'claude-sonnet-4-6',
        })}
      />,
    );
    const row = container.querySelector('[data-role="assistant"]');
    expect(row).not.toBeNull();
    expect(row).toHaveClass('bg-background');
    expect(row).not.toHaveClass('bg-muted/30');
    expect(screen.getByText('claude-sonnet-4-6')).toBeInTheDocument();
  });

  it('只有思考过程没有正文时给出明确提示并展开内容', () => {
    render(
      <MessageItem
        message={makeMessage({
          role: 'assistant',
          content: [{ type: 'thinking', thinking: '内部分析' }],
          streaming: false,
        })}
      />,
    );

    expect(screen.getByText('模型只返回思考过程，未返回正文。')).toBeInTheDocument();
    expect(screen.getByText('内部分析')).toBeInTheDocument();
  });
});
