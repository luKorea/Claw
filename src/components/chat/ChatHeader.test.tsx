import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatHeader } from '@/components/chat/ChatHeader';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useConversations } from '@/hooks/useConversations';
import { useModelSelection } from '@/hooks/useModelSelection';
import { useSettingsStore } from '@/stores/settings';
import {
  resetWorkstationStoreForTest,
  useWorkstationStore,
} from '@/stores/workstation';
import { DEFAULT_THINKING_BUDGET } from '@/types/claude';

vi.mock('@/hooks/useConversations', () => ({
  useConversations: vi.fn(),
}));

vi.mock('@/hooks/useModelSelection', () => ({
  useModelSelection: vi.fn(),
}));

const mockedUseConversations = vi.mocked(useConversations);
const mockedUseModelSelection = vi.mocked(useModelSelection);

function renderHeader() {
  return render(
    <TooltipProvider>
      <ChatHeader />
    </TooltipProvider>,
  );
}

describe('ChatHeader', () => {
  const selectModel = vi.fn();

  beforeEach(() => {
    selectModel.mockReset();
    resetWorkstationStoreForTest();
    useSettingsStore.setState({
      theme: 'light',
      defaultModel: 'MiniMax-M2.7',
      defaultThinkingEnabled: false,
      defaultThinkingBudget: DEFAULT_THINKING_BUDGET,
    });
    mockedUseConversations.mockReturnValue({
      current: {
        id: 'c1',
        title: 'Test Conversation',
        model: 'MiniMax-M2.7',
        system_prompt: null,
        thinking_enabled: 0,
        thinking_budget: null,
        approval_mode: 'ask',
        created_at: 0,
        updated_at: 0,
      },
      update: vi.fn(),
    } as unknown as ReturnType<typeof useConversations>);
    mockedUseModelSelection.mockReturnValue({
      grouped: {
        MiniMax: [
          {
            id: 'MiniMax-M2.7',
            label: 'MiniMax M2.7',
            provider: 'minimaxi',
            family: 'm2',
            supportsThinking: true,
            groupLabel: 'MiniMax',
          },
        ],
        自定义: [
          {
            id: 'custom-model:llm:Coding-Doubao-Seed-2.0',
            label: 'LLM · Coding-Doubao-Seed-2.0-Coding',
            provider: 'custom:llm',
            family: 'openai-compatible',
            supportsThinking: false,
            groupLabel: '自定义',
          },
        ],
      },
      flat: [],
      configuredProviders: new Set(['minimaxi']),
      hasAvailableModels: true,
      firstModelId: 'MiniMax-M2.7',
      isModelAvailable: () => true,
      getModelLabel: () => 'MiniMax M2.7',
      requestedModelId: 'MiniMax-M2.7',
      selectedModelId: 'MiniMax-M2.7',
      selectedLabel: 'MiniMax M2.7',
      invalidModelId: null,
      selectModel,
    } as unknown as ReturnType<typeof useModelSelection>);
  });

  it('承载唯一内联模型切换器，支持搜索长模型名、滚动视口与一键前往模型服务配置', () => {
    renderHeader();

    const picker = screen.getByTestId('header-model-picker');
    expect(picker).toHaveTextContent('MiniMax M2.7');
    expect(screen.getByText('Test Conversation')).toBeInTheDocument();

    fireEvent.click(picker);

    const modelList = screen.getByTestId('header-model-list');
    expect(modelList).toHaveClass('max-h-72', 'overflow-y-auto');

    fireEvent.change(screen.getByLabelText('搜索模型'), {
      target: { value: 'Doubao' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Coding-Doubao/ }));
    expect(selectModel).toHaveBeenCalledWith(
      'custom-model:llm:Coding-Doubao-Seed-2.0',
    );

    // 重新打开弹窗，点击「前往模型服务配置」跳转到 Settings('providers')
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole('button', { name: '前往模型服务配置' }));
    expect(useWorkstationStore.getState().activeNavView).toBe('settings');
    expect(useWorkstationStore.getState().activeSettingsSection).toBe('providers');
  });

  it('头部不再堆砌思考开关（已移入底部 2-Tier Composer），仅保留静谧控制项', () => {
    renderHeader();

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getByTestId('agent-profile-selector')).toBeInTheDocument();
    expect(screen.getByTestId('approval-mode-pill')).toHaveTextContent('询问');
    expect(screen.getByTestId('context-window-meter')).toHaveTextContent('%');
    expect(screen.getByTestId('toggle-right-canvas')).toBeInTheDocument();
  });

  it('区分官方内置动态模型与自定义中转模型：下拉展示分组属性与内置平台右侧标签，触发器提示包含归属服务商', () => {
    const deepseekDynamic = {
      id: 'deepseek-v4-pro',
      label: 'deepseek-v4-pro',
      provider: 'deepseek' as const,
      family: 'deepseek-v4-pro',
      supportsThinking: false,
      groupLabel: 'DeepSeek',
    };
    const customSameName = {
      id: 'custom-model:llm:deepseek-v4-pro',
      label: 'LLM · deepseek-v4-pro',
      provider: 'custom:llm' as const,
      family: 'openai-compatible',
      supportsThinking: true,
      groupLabel: 'LLM · 自定义',
    };

    mockedUseModelSelection.mockReturnValue({
      grouped: {
        DeepSeek: [deepseekDynamic],
        'LLM · 自定义': [customSameName],
      },
      flat: [deepseekDynamic, customSameName],
      configuredProviders: new Set(['deepseek']),
      hasAvailableModels: true,
      firstModelId: 'deepseek-v4-pro',
      isModelAvailable: () => true,
      getModelLabel: (id: string) =>
        id === 'deepseek-v4-pro' ? 'deepseek-v4-pro' : 'LLM · deepseek-v4-pro',
      requestedModelId: 'deepseek-v4-pro',
      selectedModelId: 'deepseek-v4-pro',
      selectedLabel: 'deepseek-v4-pro',
      invalidModelId: null,
      selectModel,
    } as unknown as ReturnType<typeof useModelSelection>);

    renderHeader();

    const picker = screen.getByTestId('header-model-picker');
    expect(picker).toHaveAttribute('title', 'DeepSeek · deepseek-v4-pro');

    fireEvent.click(picker);
    const modelList = screen.getByTestId('header-model-list');
    expect(modelList).toHaveTextContent('内置平台');
    expect(modelList).toHaveTextContent('自定义平台');

    // 内置动态模型（label === id）右侧展示归属平台标签，避免与自定义 LLM 混淆
    const officialBtn = screen.getByRole('button', {
      name: /deepseek-v4-pro DeepSeek/,
    });
    expect(officialBtn).toHaveAttribute('title', 'DeepSeek · deepseek-v4-pro');

    const customBtn = screen.getByRole('button', {
      name: /LLM · deepseek-v4-pro/,
    });
    expect(customBtn).toHaveAttribute(
      'title',
      'LLM · deepseek-v4-pro（LLM · 自定义）',
    );
  });

  it('关闭模型选择器清空搜索词，并支持 ↑/↓/Enter 键盘选择模型', () => {
    renderHeader();

    const picker = screen.getByTestId('header-model-picker');
    fireEvent.click(picker);

    const searchInput = screen.getByLabelText('搜索模型');
    fireEvent.change(searchInput, { target: { value: 'MiniMax' } });
    expect(searchInput).toHaveValue('MiniMax');

    // 关闭弹窗后重新打开，搜索词应自动清空
    fireEvent.click(picker);
    fireEvent.click(picker);
    const reopenedInput = screen.getByLabelText('搜索模型');
    expect(reopenedInput).toHaveValue('');

    // 按 ↓ 选中第二项后按 Enter 确认选择
    fireEvent.keyDown(reopenedInput, { key: 'ArrowDown' });
    fireEvent.keyDown(reopenedInput, { key: 'Enter' });
    expect(selectModel).toHaveBeenCalledWith(
      'custom-model:llm:Coding-Doubao-Seed-2.0',
    );
  });
});
