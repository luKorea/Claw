import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useChat', () => ({
  useChat: vi.fn(),
}));

vi.mock('@/hooks/useModelSelection', () => ({
  useModelSelection: vi.fn(),
}));

import {
  DEFAULT_VISIBLE_WINDOW,
  MessageList,
  WINDOW_EXPAND_STEP,
} from '@/components/chat/MessageList';
import { useChat } from '@/hooks/useChat';
import { useModelSelection } from '@/hooks/useModelSelection';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';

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
    useSettingsStore.setState({ locale: 'system' });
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

function buildSequentialMessages(count: number, prefix = 'msg'): ChatMessage[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const isUser = num % 2 === 1;
    return {
      id: `${prefix}-${num}`,
      parentId: num > 1 ? `${prefix}-${num - 1}` : null,
      role: isUser ? 'user' : 'assistant',
      content: [{ type: 'text', text: `${prefix}-body-${num}` }],
      createdAt: num * 1000,
    };
  });
}

describe('MessageList long-conversation windowing', () => {
  beforeEach(() => {
    resetWorkstationStoreForTest();
    useChatStore.getState().clear();
    useSettingsStore.setState({ locale: 'system' });
    Element.prototype.scrollIntoView = vi.fn();

    mockedUseChat.mockReturnValue({
      send: vi.fn(),
      cancel: vi.fn(),
      compactConversation: vi.fn(),
      editAndFork: vi.fn(),
      regenerate: vi.fn(),
      switchBranch: vi.fn(),
      isStreaming: false,
      error: null,
    });

    mockedUseModelSelection.mockReturnValue({
      grouped: {},
      flat: [],
      configuredProviders: new Set(),
      hasAvailableModels: false,
      firstModelId: null,
      isModelAvailable: () => true,
      getModelLabel: (id: string) => id,
      requestedModelId: 'deepseek-chat',
      selectedModelId: null,
      selectedLabel: 'DeepSeek',
      invalidModelId: null,
      selectModel: vi.fn(),
    } as unknown as ReturnType<typeof useModelSelection>);
  });

  it('导出默认窗口常量，且消息数 <= 40 时不显示分页条并完整渲染', () => {
    expect(DEFAULT_VISIBLE_WINDOW).toBe(40);
    expect(WINDOW_EXPAND_STEP).toBe(40);

    useChatStore.setState({
      conversationId: 'conv-short',
      messages: buildSequentialMessages(40, 'short'),
    });

    const { container } = render(<MessageList />);

    expect(screen.queryByTestId('message-list-window-bar')).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-role]')).toHaveLength(40);
    expect(screen.getByText('short-body-1')).toBeInTheDocument();
    expect(screen.getByText('short-body-40')).toBeInTheDocument();
  });

  it('100 条消息初始仅渲染最新 40 条，点击展开显示 80 条，点击显示全部渲染完整 100 条', () => {
    useChatStore.setState({
      conversationId: 'conv-100',
      messages: buildSequentialMessages(100, 'm'),
    });

    const { container } = render(<MessageList />);

    // 初始仅渲染最新 40 条（m-61 .. m-100）
    expect(container.querySelectorAll('[data-role]')).toHaveLength(40);
    expect(screen.queryByText('m-body-1')).not.toBeInTheDocument();
    expect(screen.queryByText('m-body-60')).not.toBeInTheDocument();
    expect(screen.getByText('m-body-61')).toBeInTheDocument();
    expect(screen.getByText('m-body-100')).toBeInTheDocument();

    const windowBar = screen.getByTestId('message-list-window-bar');
    expect(windowBar).toHaveTextContent('显示更早的 40 条消息（剩余 60 条）');
    expect(windowBar).toHaveTextContent('显示全部');

    // 点击展开 -> 渲染最新 80 条（m-21 .. m-100），剩余 20 条
    fireEvent.click(screen.getByTestId('message-list-expand-earlier'));
    expect(container.querySelectorAll('[data-role]')).toHaveLength(80);
    expect(screen.queryByText('m-body-20')).not.toBeInTheDocument();
    expect(screen.getByText('m-body-21')).toBeInTheDocument();
    expect(screen.getByTestId('message-list-window-bar')).toHaveTextContent(
      '显示更早的 20 条消息（剩余 20 条）',
    );

    // 点击显示全部 -> 渲染全部 100 条，分页条消失
    fireEvent.click(screen.getByTestId('message-list-show-all'));
    expect(container.querySelectorAll('[data-role]')).toHaveLength(100);
    expect(screen.getByText('m-body-1')).toBeInTheDocument();
    expect(screen.getByText('m-body-100')).toBeInTheDocument();
    expect(screen.queryByTestId('message-list-window-bar')).not.toBeInTheDocument();
  });

  it('英文语言模式下展示双语分页按钮，且切换会话后自动重置窗口为 40 条', () => {
    useSettingsStore.setState({ locale: 'en-US' });
    const convAMessages = buildSequentialMessages(100, 'a');
    const convBMessages = buildSequentialMessages(95, 'b');

    useChatStore.setState({
      conversationId: 'conv-a',
      messages: convAMessages,
    });

    const { container, rerender } = render(<MessageList />);

    const bar = screen.getByTestId('message-list-window-bar');
    expect(bar).toHaveTextContent('Show 40 earlier messages (60 hidden)');
    expect(bar).toHaveTextContent('Show all');

    fireEvent.click(screen.getByTestId('message-list-expand-earlier'));
    expect(container.querySelectorAll('[data-role]')).toHaveLength(80);

    // 切换会话到 conv-b -> 窗口重置回 40
    useChatStore.setState({
      conversationId: 'conv-b',
      messages: convBMessages,
    });
    rerender(<MessageList />);
    expect(container.querySelectorAll('[data-role]')).toHaveLength(40);
    expect(screen.getByTestId('message-list-window-bar')).toHaveTextContent(
      'Show 40 earlier messages (55 hidden)',
    );

    // 切回 conv-a -> 依然从 40 条开始，不会沿用旧展开状态
    useChatStore.setState({
      conversationId: 'conv-a',
      messages: convAMessages,
    });
    rerender(<MessageList />);
    expect(container.querySelectorAll('[data-role]')).toHaveLength(40);
  });

  it('展开更早消息时保持当前阅读滚动偏移（scrollTop 补偿新增高度）', () => {
    useChatStore.setState({
      conversationId: 'conv-scroll',
      messages: buildSequentialMessages(90, 's'),
    });

    const { container } = render(<MessageList />);
    const viewport = container.querySelector(
      '[data-radix-scroll-area-viewport]',
    ) as HTMLDivElement;
    expect(viewport).not.toBeNull();

    let currentScrollHeight = 1000;
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => currentScrollHeight,
    });
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      value: 400,
    });
    viewport.scrollTop = 120;

    // 模拟展开后容器高度增长 800px（在真实 DOM 中发生于 commit 后、useLayoutEffect 前）
    const expandBtn = screen.getByTestId('message-list-expand-earlier');
    let readCount = 0;
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get: () => {
        readCount += 1;
        // 第 1 次在点击回调 captureScrollAnchorBeforeExpand 中读取（展开前 1000），
        // 后续在 useLayoutEffect 中读取（展开后 1800）
        return readCount === 1 ? 1000 : 1800;
      },
    });
    currentScrollHeight = 1800;
    expect(currentScrollHeight).toBe(1800);

    fireEvent.click(expandBtn);

    expect(viewport.scrollTop).toBe(920); // 120 + (1800 - 1000)
  });
});
