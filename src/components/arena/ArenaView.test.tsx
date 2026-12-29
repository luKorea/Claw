import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ArenaView } from '@/components/arena/ArenaView';
import { useAvailableModels } from '@/hooks/useAvailableModels';
import { resetArenaStoreForTest, useArenaStore } from '@/stores/arena';
import { resetCustomProvidersStoreForTest } from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import { resetWorkstationStoreForTest, useWorkstationStore } from '@/stores/workstation';

vi.mock('@/hooks/useAvailableModels', () => ({
  useAvailableModels: vi.fn(),
}));

const mockedUseAvailableModels = vi.mocked(useAvailableModels);

describe('ArenaView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetArenaStoreForTest();
    resetWorkstationStoreForTest();
    resetCustomProvidersStoreForTest();
    useSettingsStore.setState({ sendShortcut: 'enter' });

    mockedUseAvailableModels.mockReturnValue({
      grouped: {
        Anthropic: [
          {
            id: 'claude-sonnet-4-6',
            provider: 'anthropic',
            label: 'Claude Sonnet 4.6',
            family: 'sonnet',
            supportsThinking: true,
            groupLabel: 'Anthropic',
          },
          {
            id: 'claude-opus-4-6',
            provider: 'anthropic',
            label: 'Claude Opus 4.6',
            family: 'opus',
            supportsThinking: true,
            groupLabel: 'Anthropic',
          },
        ],
        OpenAI: [
          {
            id: 'gpt-5',
            provider: 'openai',
            label: 'GPT-5',
            family: 'gpt-5',
            supportsThinking: true,
            groupLabel: 'OpenAI',
          },
        ],
        MiniMax: [
          {
            id: 'MiniMax-M2.7',
            provider: 'minimaxi',
            label: 'MiniMax M2.7',
            family: 'm2',
            supportsThinking: true,
            groupLabel: 'MiniMax',
          },
        ],
      },
      flat: [
        {
          id: 'claude-sonnet-4-6',
          provider: 'anthropic',
          label: 'Claude Sonnet 4.6',
          family: 'sonnet',
          supportsThinking: true,
          groupLabel: 'Anthropic',
        },
        {
          id: 'claude-opus-4-6',
          provider: 'anthropic',
          label: 'Claude Opus 4.6',
          family: 'opus',
          supportsThinking: true,
          groupLabel: 'Anthropic',
        },
        {
          id: 'gpt-5',
          provider: 'openai',
          label: 'GPT-5',
          family: 'gpt-5',
          supportsThinking: true,
          groupLabel: 'OpenAI',
        },
        {
          id: 'MiniMax-M2.7',
          provider: 'minimaxi',
          label: 'MiniMax M2.7',
          family: 'm2',
          supportsThinking: true,
          groupLabel: 'MiniMax',
        },
      ],
      configuredProviders: new Set(['anthropic', 'openai', 'minimaxi']),
      hasAvailableModels: true,
      firstModelId: 'claude-sonnet-4-6',
      isModelAvailable: () => true,
      getModelLabel: (id) => id,
    });
  });

  it('渲染默认 3 栏无边距分屏，支持 2 栏 / 3 栏 / 4 网格（2×2）切换及添加本地 Ollama 模型', async () => {
    useWorkstationStore.setState({
      activeNavView: 'arena',
      localModels: [
        {
          runtime: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          available: true,
          models: ['qwen2.5-coder:14b'],
        },
      ],
    });

    const { container } = render(<ArenaView />);

    expect(screen.getByText('多模型对比')).toBeInTheDocument();
    expect(screen.getByText('3 / 4 模型')).toBeInTheDocument();
    expect(screen.getByText('本地 1')).toBeInTheDocument();
    expect(screen.getByTestId('arena-grid')).toHaveClass('lg:grid-cols-3');
    // 确认完全移除原生下拉框元素
    expect(container.querySelectorAll('select')).toHaveLength(0);

    // 通过 + 添加模型 Popover 搜索并添加本地 Ollama 模型到第 4 栏（2×2 网格）
    fireEvent.click(screen.getByRole('button', { name: '添加模型' }));
    const searchInput = await screen.findByLabelText('搜索模型');
    fireEvent.change(searchInput, { target: { value: 'qwen2.5' } });
    fireEvent.click(screen.getByRole('button', { name: /qwen2\.5-coder:14b/i }));

    await waitFor(() => {
      expect(screen.getByText('4 / 4 模型')).toBeInTheDocument();
    });
    expect(screen.getByTestId('arena-grid')).toHaveClass('md:grid-cols-2', 'md:grid-rows-2');
    expect(screen.queryByRole('button', { name: '添加模型' })).not.toBeInTheDocument();

    // 使用分栏布局切换器切回 2 栏，再切到 4 网格
    const layoutGroup = screen.getByRole('group', { name: '分栏布局' });
    fireEvent.click(within(layoutGroup).getByRole('button', { name: '2 栏' }));
    expect(screen.getByText('2 / 4 模型')).toBeInTheDocument();
    expect(screen.getByTestId('arena-grid')).toHaveClass('md:grid-cols-2');
    expect(screen.queryByRole('button', { name: /^移除 / })).not.toBeInTheDocument();

    fireEvent.click(within(layoutGroup).getByRole('button', { name: '4 网格' }));
    await waitFor(() => {
      expect(screen.getByText('4 / 4 模型')).toBeInTheDocument();
    });
    expect(screen.getByTestId('arena-grid')).toHaveClass('md:grid-rows-2');
  });

  it('支持通过每栏自定义 Popover 模型切换器（选择第 1 列模型）更换模型与同步滚动同步', async () => {
    render(<ArenaView />);

    const col1Picker = screen.getByRole('button', { name: '选择第 1 列模型' });
    expect(col1Picker).toHaveTextContent('Claude Sonnet 4.6');

    fireEvent.click(col1Picker);
    const searchInput = await screen.findByLabelText('搜索模型');
    fireEvent.change(searchInput, { target: { value: 'Opus' } });
    fireEvent.click(screen.getByRole('button', { name: /Claude Opus 4\.6/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '选择第 1 列模型' })).toHaveTextContent(
        'Claude Opus 4.6',
      );
    });

    // 验证同步滚动默认开启并同步各分屏面板的滚动比例
    const syncBtn = screen.getByRole('button', { name: /同步滚动/i });
    expect(syncBtn).toHaveAttribute('aria-pressed', 'true');

    const pane0 = screen.getByTestId('arena-pane-body-0');
    const pane1 = screen.getByTestId('arena-pane-body-1');
    Object.defineProperty(pane0, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(pane0, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(pane1, 'scrollHeight', { value: 600, configurable: true });
    Object.defineProperty(pane1, 'clientHeight', { value: 200, configurable: true });

    pane0.scrollTop = 400; // 50%
    fireEvent.scroll(pane0);
    expect(pane1.scrollTop).toBe(200); // 50% of (600 - 200)
  });

  it('支持快速对比卡片填充、共享提示词输入、深度思考胶囊开关与并行发送', async () => {
    const runAllSpy = vi.fn(async () => {});
    useArenaStore.setState({ runAll: runAllSpy });

    render(<ArenaView />);

    // 点击快速对比卡片填充提示词
    fireEvent.click(screen.getByRole('button', { name: /框架性能/i }));
    const textarea = screen.getByLabelText('Arena 共享提示词') as HTMLTextAreaElement;
    expect(textarea.value).toContain('React 19 Compiler');

    fireEvent.change(textarea, { target: { value: '对比 Rust 与 Go 的并发模型' } });

    // 开启深度思考胶囊开关
    const thinkingSwitch = screen.getByRole('switch', { name: '开启深度思考' });
    expect(thinkingSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(thinkingSwitch);
    expect(thinkingSwitch).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('button', { name: /并行发送/i }));

    await waitFor(() => {
      expect(runAllSpy).toHaveBeenCalledWith('对比 Rust 与 Go 的并发模型', {
        thinkingBudget: 8000,
      });
    });
  });

  it('渲染完成态顶栏提问横幅、内联遥测（680 ms / 360 tok / 最快 / 更省 / 思考过程）并支持选定回复转入主对话', async () => {
    const promoteSpy = vi.fn(async () => {
      useWorkstationStore.getState().setActiveNavView('chat');
      return 'conv_promoted_1';
    });

    useWorkstationStore.setState({ activeNavView: 'arena' });
    useArenaStore.setState({
      prompt: '解释虚拟 DOM Diff',
      running: false,
      promoteWinnerToChat: promoteSpy,
      columns: [
        {
          id: 'col_a',
          model: 'claude-sonnet-4-6',
          status: 'done',
          text: 'Claude 给出分层的 **Fiber 架构** 说明。',
          thinking: '先梳理双缓存树结构',
          usage: { input_tokens: 120, output_tokens: 240 },
          durationMs: 680,
          estimatedCostUsd: 0.004,
          error: null,
        },
        {
          id: 'col_b',
          model: 'gpt-5',
          status: 'done',
          text: 'GPT-5 对比了启发式同层比较策略。',
          thinking: '',
          usage: { input_tokens: 120, output_tokens: 180 },
          durationMs: 920,
          estimatedCostUsd: 0.0021,
          error: null,
        },
      ],
    });

    render(<ArenaView />);

    expect(screen.getByTestId('arena-question-banner')).toHaveTextContent(
      '解释虚拟 DOM Diff',
    );
    expect(screen.getByText('680 ms')).toBeInTheDocument();
    expect(screen.getAllByText('360 tok').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('最快')).toBeInTheDocument();
    expect(screen.getByText('更省')).toBeInTheDocument();
    expect(screen.getByTestId('thinking-summary-label')).toHaveTextContent(/已深度思考/);
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'closed');

    const promoteButtons = screen.getAllByRole('button', {
      name: /选定此回复，转入主对话/i,
    });
    expect(promoteButtons).toHaveLength(2);

    fireEvent.click(promoteButtons[0]!);

    await waitFor(() => {
      expect(promoteSpy).toHaveBeenCalledWith('col_a');
      expect(useWorkstationStore.getState().activeNavView).toBe('chat');
    });
  });

  it('流式运行中展示全部停止与单列停止按钮，错误态支持单列重试并遵循全局 sendShortcut 设置', async () => {
    const cancelAllSpy = vi.fn();
    const cancelColumnSpy = vi.fn();
    const retryColumnSpy = vi.fn(async () => {});
    const runAllSpy = vi.fn(async () => {});
    useArenaStore.setState({
      prompt: '并发测试',
      running: true,
      cancelAll: cancelAllSpy,
      cancelColumn: cancelColumnSpy,
      retryColumn: retryColumnSpy,
      runAll: runAllSpy,
      columns: [
        {
          id: 'col_stream',
          model: 'claude-sonnet-4-6',
          status: 'streaming',
          text: '',
          thinking: '正在推演架构细节',
          usage: null,
          durationMs: null,
          estimatedCostUsd: null,
          error: null,
        },
        {
          id: 'col_err',
          model: 'gpt-5',
          status: 'error',
          text: '',
          thinking: '',
          usage: null,
          durationMs: 120,
          estimatedCostUsd: null,
          error: 'API Key 未配置',
        },
      ],
    });

    render(<ArenaView />);

    // 流式思考期（无正文）自动展开 ThinkingBlock
    expect(screen.getByTestId('thinking-block')).toHaveAttribute('data-state', 'open');
    expect(screen.getByText('API Key 未配置')).toBeInTheDocument();

    // 单列报错提供「单列重试」按钮并调用 retryColumn
    fireEvent.click(screen.getByRole('button', { name: '单列重试 GPT-5' }));
    expect(retryColumnSpy).toHaveBeenCalledWith('col_err');

    fireEvent.click(screen.getByRole('button', { name: '停止 Claude Sonnet 4.6' }));
    expect(cancelColumnSpy).toHaveBeenCalledWith('col_stream');

    fireEvent.click(screen.getByRole('button', { name: /全部停止/i }));
    expect(cancelAllSpy).toHaveBeenCalledTimes(1);

    // 切换全局 sendShortcut 为 mod+enter 时：单按 Enter 不发送，⌘+Enter 才发送
    act(() => {
      useSettingsStore.setState({ sendShortcut: 'mod+enter' });
      useArenaStore.setState({ running: false, prompt: '快捷键测试' });
    });
    const textarea = screen.getByLabelText('Arena 共享提示词');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(runAllSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    await waitFor(() => {
      expect(runAllSpy).toHaveBeenCalledWith('快捷键测试', { thinkingBudget: null });
    });
  });
});
