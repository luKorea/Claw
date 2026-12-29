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
});
