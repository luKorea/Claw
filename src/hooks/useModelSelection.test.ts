import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateMock = vi.fn().mockResolvedValue(undefined);
let currentConversation: { id: string; model: string } | null = null;

vi.mock('@/hooks/useAvailableModels', () => ({
  useAvailableModels: () => ({
    groups: [],
    flat: [
      {
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6',
        provider: 'anthropic',
        groupLabel: 'Anthropic',
      },
      {
        id: 'gpt-5',
        label: 'GPT-5',
        provider: 'openai',
        groupLabel: 'OpenAI',
      },
    ],
    hasAvailableModels: true,
    firstModelId: 'claude-sonnet-4-6',
    isModelAvailable: (id: string) =>
      id === 'claude-sonnet-4-6' || id === 'gpt-5',
    getModelLabel: (id: string) => (id === 'gpt-5' ? 'GPT-5' : 'Claude Sonnet 4.6'),
  }),
  resolveAvailableModelId: (requested: string | null | undefined) =>
    requested ?? null,
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({
    current: currentConversation,
    update: updateMock,
  }),
}));

import { useModelSelection } from '@/hooks/useModelSelection';
import { useChatStore } from '@/stores/chat';
import { useSettingsStore } from '@/stores/settings';

describe('useModelSelection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentConversation = null;
    useChatStore.getState().setError(null);
    useSettingsStore.getState().setDefaultModel('claude-sonnet-4-6');
  });

  it('在已有会话中切换模型时同时更新当前会话与全局默认模型，防止下次提问回弹旧模型', () => {
    currentConversation = { id: 'conv-1', model: 'claude-sonnet-4-6' };

    const { result } = renderHook(() => useModelSelection());

    act(() => {
      result.current.selectModel('gpt-5');
    });

    expect(useSettingsStore.getState().defaultModel).toBe('gpt-5');
    expect(updateMock).toHaveBeenCalledWith({ id: 'conv-1', model: 'gpt-5' });
  });

  it('在无会话欢迎页切换模型时直接持久化全局默认模型', () => {
    currentConversation = null;

    const { result } = renderHook(() => useModelSelection());

    act(() => {
      result.current.selectModel('gpt-5');
    });

    expect(useSettingsStore.getState().defaultModel).toBe('gpt-5');
    expect(updateMock).not.toHaveBeenCalled();
  });
});
