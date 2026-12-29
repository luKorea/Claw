import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(),
}));

vi.mock('@/hooks/useModelSelection', () => ({
  useModelSelection: vi.fn(),
}));

import { MessageList } from '@/components/chat/MessageList';
import { useChat } from '@/hooks/useChat';
import { useModelSelection } from '@/hooks/useModelSelection';
import { useChatStore } from '@/stores/chat';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';

const mockedUseChat = vi.mocked(useChat);
const mockedUseModelSelection = vi.mocked(useModelSelection);

describe('MessageList ChatErrorBanner & smart scroll UX', () => {
  const selectModel = vi.fn();
  const send = vi.fn();
  const regenerate = vi.fn();

  beforeEach(() => {
    selectModel.mockReset();
    send.mockReset();
    regenerate.mockReset();
    resetWorkstationStoreForTest();
    useChatStore.getState().clear();
    Element.prototype.scrollIntoView = vi.fn();

    mockedUseChat.mockReturnValue({
      send,
      cancel: vi.fn(),
      compactConversation: vi.fn(),
      editAndFork: vi.fn(),
      regenerate,
      switchBranch: vi.fn(),
      isStreaming: false,
      error: null,
    });

    mockedUseModelSelection.mockReturnValue({
      grouped: {},
      flat: [
        {
          id: 'deepseek-chat',
          label: 'DeepSeek-V3 Chat',
          provider: 'deepseek',
          family: 'v3',
          supportsThinking: false,
          groupLabel: 'DeepSeek',
        },
        {
          id: 'gpt-5',
          label: 'GPT-5',
          provider: 'openai',
          family: 'gpt-5',
          supportsThinking: true,
          groupLabel: 'OpenAI',
        },
        {
          id: 'custom-model:llm:deepseek-v4-pro',
          label: 'LLM · deepseek-v4-pro',
          provider: 'custom:llm',
          family: 'openai-compatible',
          supportsThinking: true,
          groupLabel: 'LLM · 自定义',
        },
      ],
      configuredProviders: new Set(['deepseek', 'openai']),
      hasAvailableModels: true,
      firstModelId: 'deepseek-chat',
      isModelAvailable: () => true,
      getModelLabel: (id: string) => id,
      requestedModelId: 'deepseek-chat',
      selectedModelId: 'deepseek-chat',
      selectedLabel: 'DeepSeek-V3 Chat',
      invalidModelId: null,
      selectModel,
    } as unknown as ReturnType<typeof useModelSelection>);
  });

  it('402 余额不足错误展示清晰诊断卡片、支持一键重试、切换模型自动清错、跳转模型服务与关闭', async () => {
    useChatStore.setState({
      messages: [
        {
          id: 'u1',
          parentId: null,
          role: 'user',
          content: [{ type: 'text', text: '帮我分析这段代码' }],
          createdAt: 1,
        },
      ],
      error: '[DeepSeek · api.deepseek.com] HTTP 402: Insufficient Balance',
    });

    const { rerender } = render(<MessageList />);

    const banner = screen.getByTestId('chat-error-banner');
    expect(banner).toHaveTextContent('当前模型服务商账户余额不足 (402)');
    expect(banner).toHaveTextContent(
      '可一键切换至其他已配置服务商，或在「模型服务」中停用该内置平台。',
    );
    expect(banner).toHaveTextContent('Insufficient Balance');

    // 前往模型服务
    fireEvent.click(screen.getByTestId('chat-error-open-settings'));
    expect(useWorkstationStore.getState().activeNavView).toBe('settings');
    expect(useWorkstationStore.getState().activeSettingsSection).toBe('providers');

    // 静态平台失败时优先推荐自定义服务商模型，点击切换同时清除错误条
    const switchBtn = screen.getByTestId('chat-error-switch-model');
    expect(switchBtn).toHaveTextContent('切换至 LLM · deepseek-v4-pro');
    fireEvent.click(switchBtn);
    expect(selectModel).toHaveBeenCalledWith('custom-model:llm:deepseek-v4-pro');
    expect(useChatStore.getState().error).toBeNull();

    // 重新触发错误 -> 点击「重试上一条消息」清错并重发最后一条用户消息
    useChatStore.setState({
      error: '[DeepSeek · api.deepseek.com] HTTP 402: Insufficient Balance',
    });
    rerender(<MessageList />);
    fireEvent.click(screen.getByTestId('chat-error-retry'));
    expect(useChatStore.getState().error).toBeNull();
    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '帮我分析这段代码',
          parentId: null,
        }),
      );
    });

    // 关闭错误提示
    useChatStore.setState({
      error: '[DeepSeek · api.deepseek.com] HTTP 402: Insufficient Balance',
    });
    rerender(<MessageList />);
    fireEvent.click(screen.getByTestId('chat-error-dismiss'));
    expect(useChatStore.getState().error).toBeNull();
  });

  it('自定义平台失败时优先推荐内置服务商模型，并正确分类 401 / 404 / 429 / 未知错误', () => {
    mockedUseModelSelection.mockReturnValue({
      grouped: {},
      flat: [
        {
          id: 'custom-model:llm:deepseek-v4-pro',
          label: 'LLM · deepseek-v4-pro',
          provider: 'custom:llm',
          family: 'openai-compatible',
          supportsThinking: true,
          groupLabel: 'LLM · 自定义',
        },
        {
          id: 'claude-sonnet-4-6',
          label: 'Claude Sonnet 4.6',
          provider: 'anthropic',
          family: 'sonnet',
          supportsThinking: true,
          groupLabel: 'Anthropic',
        },
      ],
      configuredProviders: new Set(['anthropic']),
      hasAvailableModels: true,
      firstModelId: 'custom-model:llm:deepseek-v4-pro',
      isModelAvailable: () => true,
      getModelLabel: (id: string) => id,
      requestedModelId: 'custom-model:llm:deepseek-v4-pro',
      selectedModelId: 'custom-model:llm:deepseek-v4-pro',
      selectedLabel: 'LLM · deepseek-v4-pro',
      invalidModelId: null,
      selectModel,
    } as unknown as ReturnType<typeof useModelSelection>);

    const cases: Array<[string, string]> = [
      ['HTTP 401 invalid_api_key', 'API 密钥无效或已过期 (401)'],
      ['分组下模型无可用渠道 (model_not_found)', '当前模型在此服务商下不可用'],
      ['HTTP 429 rate_limit exceeded', '请求频率受限 (429)'],
      ['Network timeout while streaming', '请求失败'],
    ];

    const { rerender } = render(<MessageList />);
    for (const [rawError, expectedHeadline] of cases) {
      useChatStore.setState({ error: rawError });
      rerender(<MessageList />);
      const banner = screen.getByTestId('chat-error-banner');
      expect(banner).toHaveTextContent(expectedHeadline);
      expect(screen.getByTestId('chat-error-switch-model')).toHaveTextContent(
        '切换至 Claude Sonnet 4.6',
      );
    }
  });

  it('Viewport 向上滚动超过 48px 解锁贴底并显示悬浮「回到底部」按钮，点击后恢复贴底', () => {
    useChatStore.setState({
      isStreaming: true,
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: [{ type: 'text', text: '长回复测试' }],
          createdAt: 1,
        },
      ],
    });

    const { container } = render(<MessageList />);
    const viewport = container.querySelector('[data-radix-scroll-area-viewport]') as HTMLDivElement;
    expect(viewport).not.toBeNull();

    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 400 });
    viewport.scrollTop = 500; // distance = 300 > 48

    fireEvent.scroll(viewport);

    const jumpBtn = screen.getByTestId('jump-to-bottom');
    expect(jumpBtn).toBeInTheDocument();
    expect(jumpBtn).toHaveTextContent('回到底部');

    fireEvent.click(jumpBtn);
    expect(screen.queryByTestId('jump-to-bottom')).not.toBeInTheDocument();
  });
});
