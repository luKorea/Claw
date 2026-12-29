import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { SpotlightApp } from '@/components/spotlight/SpotlightApp';
import { runChatTurn } from '@/lib/chat-engine';
import type * as ChatEngineModule from '@/lib/chat-engine';
import { useSettingsStore } from '@/stores/settings';
import { resetWorkstationStoreForTest, useWorkstationStore } from '@/stores/workstation';

const mockedInvoke = vi.mocked(invoke);
const mockedRunChatTurn = vi.mocked(runChatTurn);

vi.mock('@/lib/chat-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatEngineModule>();
  return {
    ...actual,
    runChatTurn: vi.fn(async function* () {
      yield { type: 'turn_start' as const, turn: 1, messageId: 'spot_a_1' };
      yield { type: 'text_delta' as const, messageId: 'spot_a_1', text: '这是 **流式回答** 第一段，' };
      yield { type: 'text_delta' as const, messageId: 'spot_a_1', text: '也是完整结论。' };
      yield { type: 'turn_done' as const, turn: 1, messageId: 'spot_a_1', usage: null };
      yield { type: 'final_done' as const, totalTurns: 1, lastUsage: null };
    }),
  };
});

describe('SpotlightApp', () => {
  beforeEach(() => {
    resetWorkstationStoreForTest();
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      defaultThinkingEnabled: true,
      quickModel: '',
      translationModel: '',
    });
    mockedRunChatTurn.mockClear();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'get_api_key') return 'sk-test-key';
      if (cmd === 'list_configured_providers') return [];
      if (cmd === 'list_custom_providers') return [];
      if (cmd === 'promote_spotlight_to_main') return undefined;
      if (cmd === 'toggle_spotlight_window') return undefined;
      return undefined;
    });
  });

  it('渲染多行输入栏、4 个即时芯片并支持 Enter 提交与流式回答', async () => {
    render(<SpotlightApp onClose={vi.fn()} />);

    const input = screen.getByLabelText('Spotlight 快速提问输入');
    expect(input.tagName).toBe('TEXTAREA');
    expect(input).toHaveFocus();
    expect(screen.getByRole('button', { name: '解释剪贴板' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '中英精准互译' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '代码审查' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提炼核心要点' })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'line 1\n解释 React Compiler 原理' } });
    expect(input).toHaveValue('line 1\n解释 React Compiler 原理');
    fireEvent.keyDown(input, { key: 'Enter' });

    const strongEl = await screen.findByText('流式回答');
    expect(strongEl.tagName).toBe('STRONG');
    expect(screen.getByText(/也是完整结论。/)).toBeInTheDocument();
  });

  it('点击解释剪贴板读取剪贴板内容并立即提问', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: vi.fn().mockResolvedValue('const x: unknown = 42;'),
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      configurable: true,
    });

    render(<SpotlightApp onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '解释剪贴板' }));

    expect(await screen.findByText(/也是完整结论。/)).toBeInTheDocument();
  });

  it('预览浮层态转入主工作台直接写入 store（含实际模型与思考配置）且不双重触发 Tauri 事件', async () => {
    const onClose = vi.fn();
    useWorkstationStore.setState({ activeNavView: 'analytics', spotlightPreviewOpen: true });

    render(<SpotlightApp onClose={onClose} />);
    const input = screen.getByLabelText('Spotlight 快速提问输入');
    fireEvent.change(input, { target: { value: '整理一份上线清单' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText(/也是完整结论。/);

    fireEvent.click(screen.getByRole('button', { name: /转入主工作台/ }));

    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'promote_spotlight_to_main',
      expect.anything(),
    );
    expect(useWorkstationStore.getState().activeNavView).toBe('chat');
    expect(useWorkstationStore.getState().pendingSpotlightPrompt).toEqual({
      prompt: '整理一份上线清单',
      reply: '这是 **流式回答** 第一段，也是完整结论。',
      model: 'claude-sonnet-4-6',
      thinkingEnabled: true,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('独立窗口态转入主工作台调用 promote_spotlight_to_main IPC 并透传模型与思考状态', async () => {
    render(<SpotlightApp />);
    const input = screen.getByLabelText('Spotlight 快速提问输入');
    fireEvent.change(input, { target: { value: '独立窗口提问' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText(/也是完整结论。/);

    fireEvent.click(screen.getByRole('button', { name: /转入主工作台/ }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('promote_spotlight_to_main', {
        prompt: '独立窗口提问',
        reply: '这是 **流式回答** 第一段，也是完整结论。',
        model: 'claude-sonnet-4-6',
        thinkingEnabled: true,
      });
    });
  });

  it('按 Esc 关闭浮层或在独立窗口模式下隐藏窗口', async () => {
    const onClose = vi.fn();
    const { unmount } = render(<SpotlightApp onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<SpotlightApp />);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('toggle_spotlight_window');
    });
  });

  it('请求失败时展示错误与「重试」按钮，点击即可重新发起请求', async () => {
    mockedRunChatTurn.mockImplementationOnce(async function* () {
      yield { type: 'error' as const, message: 'HTTP 503 upstream busy', recoverable: true };
    });

    render(<SpotlightApp onClose={vi.fn()} />);
    const input = screen.getByLabelText('Spotlight 快速提问输入');
    fireEvent.change(input, { target: { value: '检查发布状态' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    const retryBtn = await screen.findByTestId('spotlight-retry-button');
    expect(screen.getByText(/HTTP 503 upstream busy/)).toBeInTheDocument();

    fireEvent.click(retryBtn);
    expect(await screen.findByText(/也是完整结论。/)).toBeInTheDocument();
  });

  it('普通 Spotlight 提问优先路由到 quickModel，并在顶部展示解析后的模型名', async () => {
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      quickModel: 'gpt-4o-mini',
      translationModel: 'deepseek-chat',
    });

    render(<SpotlightApp onClose={vi.fn()} />);

    expect(screen.getByText('GPT-4o mini')).toBeInTheDocument();

    const input = screen.getByLabelText('Spotlight 快速提问输入');
    fireEvent.change(input, { target: { value: '总结 React 19 新特性' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await screen.findByText(/也是完整结论。/);

    expect(mockedRunChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o-mini',
        provider: 'openai',
      }),
    );
  });

  it('点击中英精准互译芯片优先路由到 translationModel，未配置时回退到 quickModel', async () => {
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      quickModel: 'gpt-4o-mini',
      translationModel: 'deepseek-chat',
    });

    const { rerender } = render(<SpotlightApp onClose={vi.fn()} />);

    const input = screen.getByLabelText('Spotlight 快速提问输入');
    fireEvent.change(input, { target: { value: 'Deterministic builds matter.' } });
    fireEvent.click(screen.getByRole('button', { name: '中英精准互译' }));

    await screen.findByText(/也是完整结论。/);

    expect(mockedRunChatTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'deepseek-chat',
        provider: 'deepseek',
      }),
    );
    expect(screen.getByText('DeepSeek-V3 Chat')).toBeInTheDocument();

    // 当 translationModel 为空时，中英精准互译回退至 quickModel
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      quickModel: 'gpt-4o-mini',
      translationModel: '',
    });
    rerender(<SpotlightApp onClose={vi.fn()} />);

    fireEvent.change(input, { target: { value: 'Zero-copy serialization' } });
    fireEvent.click(screen.getByRole('button', { name: '中英精准互译' }));

    await waitFor(() => {
      expect(mockedRunChatTurn).toHaveBeenLastCalledWith(
        expect.objectContaining({
          model: 'gpt-4o-mini',
          provider: 'openai',
        }),
      );
    });
    expect(screen.getByText('GPT-4o mini')).toBeInTheDocument();
  });
});
