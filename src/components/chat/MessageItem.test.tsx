import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageItem } from '@/components/chat/MessageItem';
import { ThinkingBlock } from '@/components/chat/ThinkingBlock';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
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

describe('MessageItem & ThinkingBlock', () => {
  beforeEach(() => {
    resetCustomProvidersStoreForTest();
  });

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

  it('助手消息直接铺陈在统一 bg-background 画布上，无割裂灰底块，并格式化展示模型名', () => {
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
    const label = screen.getByText('Claude Sonnet 4.6');
    expect(label).toBeInTheDocument();
    expect(label).toHaveAttribute('title', 'claude-sonnet-4-6');
  });

  it('自定义模型消息头展示友好的「服务商 · 模型名」而非内部 custom-model 前缀', () => {
    useCustomProvidersStore.setState({
      hydrated: true,
      providers: [
        {
          id: 'custom:llm',
          name: 'LLM',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });

    render(
      <MessageItem
        message={makeMessage({
          role: 'assistant',
          model: 'custom-model:llm:deepseek-v4-pro',
        })}
      />,
    );

    expect(screen.getByText('LLM · deepseek-v4-pro')).toBeInTheDocument();
    expect(
      screen.queryByText('custom-model:llm:deepseek-v4-pro'),
    ).not.toBeInTheDocument();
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
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'open');
  });

  it('正文内联 <think>...</think> 自动拆分为 ThinkingBlock 与纯净正文', () => {
    render(
      <MessageItem
        message={makeMessage({
          role: 'assistant',
          content: [{ type: 'text', text: '<think>先检查依赖关系</think>\n最终答案已就绪。' }],
          streaming: false,
        })}
      />,
    );

    expect(screen.getByTestId('thinking-block')).toBeInTheDocument();
    expect(screen.getByText('先检查依赖关系')).toBeInTheDocument();
    expect(screen.getByText('最终答案已就绪。')).toBeInTheDocument();
    expect(screen.queryByText(/<think>/)).not.toBeInTheDocument();
  });

  it('ThinkingBlock 流式期自动展开并在正文到达后自动折叠，且严格尊重用户手动切换状态', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { rerender } = render(
      <ThinkingBlock text="正在分析架构边界" streaming={true} hasAnswer={false} />,
    );

    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('thinking-pulse-dot')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-summary-label')).toHaveTextContent('深度思考中');

    // 复制思考内容
    fireEvent.click(screen.getByRole('button', { name: '复制思考过程' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('正在分析架构边界');
    });

    // 正文开始到达 -> 平滑自动折叠
    rerender(<ThinkingBlock text="正在分析架构边界" streaming={true} hasAnswer={true} />);
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'closed');
    expect(screen.queryByTestId('thinking-pulse-dot')).not.toBeInTheDocument();
    expect(screen.getByTestId('thinking-summary-label')).toHaveTextContent('已深度思考');

    // 用户手动展开后，即使流式状态结束也不会被强制折叠
    fireEvent.click(screen.getByTestId('thinking-block-toggle'));
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'open');

    rerender(<ThinkingBlock text="正在分析架构边界" streaming={false} hasAnswer={true} />);
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'open');
  });

  it('图片点击打开可访问 Radix Dialog 灯箱，支持关闭按钮退出', () => {
    render(
      <MessageItem
        message={makeMessage({
          role: 'user',
          content: [
            {
              type: 'image',
              mime_type: 'image/png',
              data_url: 'data:image/png;base64,AAAA',
              name: 'diagram.png',
            },
          ],
        })}
      />,
    );

    fireEvent.click(screen.getByTitle('预览图片：diagram.png'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
