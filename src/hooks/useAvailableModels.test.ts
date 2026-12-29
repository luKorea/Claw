vi.mock('@/hooks/useModels', () => ({
  useModels: vi.fn(),
}));

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resolveAvailableModelId,
  useAvailableModels,
} from '@/hooks/useAvailableModels';
import * as useModelsModule from '@/hooks/useModels';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useProviderKeysStore, type ProviderKeyState } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import {
  ALL_PROVIDER_IDS,
  MODEL_REGISTRY,
  type StaticProviderId,
} from '@/types/providers';

const mockedUseModels = vi.mocked(useModelsModule.useModels);

function keyState(configured: boolean): ProviderKeyState {
  return {
    configured,
    preview: configured ? '…test' : null,
    metadataKnown: true,
    loading: false,
    saving: false,
    error: null,
  };
}

function setConfiguredProviders(providers: StaticProviderId[]) {
  const configured = new Set(providers);
  useProviderKeysStore.setState({
    initialized: true,
    keys: Object.fromEntries(
      ALL_PROVIDER_IDS.map((provider) => [
        provider,
        keyState(configured.has(provider)),
      ]),
    ) as never,
  });
}

describe('hooks/useAvailableModels', () => {
  beforeEach(() => {
    resetCustomProvidersStoreForTest();
    useCustomProvidersStore.setState({ hydrated: true });
    useSettingsStore.setState({
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
    });
    setConfiguredProviders(['openai', 'anthropic']);
    mockedUseModels.mockReturnValue({
      ids: () => [],
      loading: () => false,
      error: () => null,
      fetchProvider: vi.fn(),
      retry: vi.fn(),
      clearError: vi.fn(),
      resetProvider: vi.fn(),
      isModelKnown: () => true,
      mergedByProvider: Object.fromEntries(
        ALL_PROVIDER_IDS.map((p) => [p, MODEL_REGISTRY[p].map((model) => model.id)]),
      ) as Record<StaticProviderId, string[]>,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('disabledProviders 立即隐藏对应内置 Provider 及其全部模型，重新开启后恢复', () => {
    const { result } = renderHook(() => useAvailableModels());
    expect(result.current.configuredProviders.has('openai')).toBe(true);
    expect(result.current.isModelAvailable('gpt-5')).toBe(true);

    act(() => {
      useSettingsStore.getState().toggleProviderEnabled('openai', false);
    });

    expect(result.current.configuredProviders.has('openai')).toBe(false);
    expect(result.current.grouped['OpenAI']).toBeUndefined();
    expect(result.current.isModelAvailable('gpt-5')).toBe(false);
    expect(result.current.isModelAvailable('claude-opus-4-8')).toBe(true);

    act(() => {
      useSettingsStore.getState().toggleProviderEnabled('openai', true);
    });

    expect(result.current.configuredProviders.has('openai')).toBe(true);
    expect(result.current.isModelAvailable('gpt-5')).toBe(true);
  });

  it('providerHiddenModels 与 providerCustomModels 对内置 Provider 立即生效', () => {
    const { result } = renderHook(() => useAvailableModels());

    act(() => {
      useSettingsStore.getState().toggleProviderModel('openai', 'gpt-4o', false);
      useSettingsStore.getState().addProviderCustomModel('openai', 'gpt-5-codex');
    });

    expect(result.current.isModelAvailable('gpt-4o')).toBe(false);
    expect(result.current.isModelAvailable('gpt-5')).toBe(true);
    expect(result.current.isModelAvailable('gpt-5-codex')).toBe(true);
    expect(
      result.current.grouped['OpenAI']?.some((m) => m.id === 'gpt-5-codex'),
    ).toBe(true);
  });

  it('自定义 Provider 同样遵循 disabledProviders、providerHiddenModels 与 providerCustomModels', () => {
    setConfiguredProviders([]);
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:openrouter',
          name: 'OpenRouter',
          protocol: 'openai-compatible',
          baseUrl: 'https://openrouter.ai/api/v1',
          modelIds: ['qwen-3', 'llama-4'],
          selectedModelId: 'qwen-3',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });

    const { result } = renderHook(() => useAvailableModels());
    expect(result.current.flat.map((m) => m.id)).toEqual([
      'custom-model:openrouter:qwen-3',
      'custom-model:openrouter:llama-4',
    ]);

    act(() => {
      useSettingsStore
        .getState()
        .toggleProviderModel('custom:openrouter', 'llama-4', false);
      useSettingsStore
        .getState()
        .addProviderCustomModel('custom:openrouter', 'deepseek-v4');
    });

    expect(result.current.flat.map((m) => m.id)).toEqual([
      'custom-model:openrouter:qwen-3',
      'custom-model:openrouter:deepseek-v4',
    ]);

    act(() => {
      useSettingsStore
        .getState()
        .toggleProviderEnabled('custom:openrouter', false);
    });
    expect(result.current.hasAvailableModels).toBe(false);
    expect(result.current.firstModelId).toBeNull();
  });

  it('自动从聊天模型列表中排除自定义中转站的生图/生视频/向量/语音模型，仅保留对话模型', () => {
    setConfiguredProviders([]);
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn',
          modelIds: [
            'qwen-image-2.0',
            'wan3.0-video',
            'qwen3.8-flash',
            'deepseek-v4-flash',
            'text-embedding-3-large',
            'whisper-1',
          ],
          selectedModelId: 'qwen3.8-flash',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });

    const { result } = renderHook(() => useAvailableModels());
    expect(result.current.flat.map((m) => m.id)).toEqual([
      'custom-model:quwork:qwen3.8-flash',
      'custom-model:quwork:deepseek-v4-flash',
    ]);
    expect(result.current.grouped['QuWork · 自定义']?.map((m) => m.id)).toEqual([
      'custom-model:quwork:qwen3.8-flash',
      'custom-model:quwork:deepseek-v4-flash',
    ]);
    expect(result.current.isModelAvailable('custom-model:quwork:qwen-image-2.0')).toBe(
      false,
    );
    expect(result.current.isModelAvailable('custom-model:quwork:wan3.0-video')).toBe(
      false,
    );
  });

  it('内置 Provider 动态拉取到的非对话模型不会混入聊天选择器，全非对话自定义中转站优雅回退', () => {
    setConfiguredProviders(['openai']);
    mockedUseModels.mockReturnValue({
      ids: () => [],
      loading: () => false,
      error: () => null,
      fetchProvider: vi.fn(),
      retry: vi.fn(),
      clearError: vi.fn(),
      resetProvider: vi.fn(),
      isModelKnown: () => true,
      mergedByProvider: {
        ...Object.fromEntries(
          ALL_PROVIDER_IDS.map((p) => [p, MODEL_REGISTRY[p].map((model) => model.id)]),
        ),
        openai: [
          ...MODEL_REGISTRY.openai.map((model) => model.id),
          'dall-e-3',
          'gpt-image-1',
          'sora-2',
          'text-embedding-3-large',
          'whisper-1',
        ],
      } as Record<StaticProviderId, string[]>,
    });

    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:fluxonly',
          name: 'Flux Only',
          protocol: 'openai-compatible',
          baseUrl: 'https://flux.example.com/v1',
          modelIds: ['flux-pro-1.1'],
          selectedModelId: 'flux-pro-1.1',
          enabled: true,
          supportsThinking: false,
          supportsTools: false,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });

    const { result } = renderHook(() => useAvailableModels());
    expect(result.current.isModelAvailable('gpt-5')).toBe(true);
    expect(result.current.isModelAvailable('dall-e-3')).toBe(false);
    expect(result.current.isModelAvailable('gpt-image-1')).toBe(false);
    expect(result.current.isModelAvailable('sora-2')).toBe(false);
    expect(result.current.isModelAvailable('text-embedding-3-large')).toBe(false);
    expect(result.current.isModelAvailable('whisper-1')).toBe(false);
    // 全部为非对话模型的自定义中转站回退展示，不破坏已有配置
    expect(result.current.isModelAvailable('custom-model:fluxonly:flux-pro-1.1')).toBe(
      true,
    );
  });

  it('resolveAvailableModelId 与 isModelAvailable 均支持裸模型 ID 匹配自定义模型（同时排除隐藏/禁用/非对话模型），getModelLabel 隐藏 custom-model 前缀', () => {
    setConfiguredProviders([]);
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro', 'qwen3.5-flash', 'hidden-chat', 'qwen-image-2.0'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });
    useSettingsStore.setState({
      disabledProviders: ['deepseek'],
      providerHiddenModels: {
        'custom:quwork': ['hidden-chat'],
      },
      providerCustomModels: {},
    });

    const { result } = renderHook(() => useAvailableModels());
    expect(resolveAvailableModelId('qwen3.5-flash', result.current.flat)).toBe(
      'custom-model:quwork:qwen3.5-flash',
    );
    expect(result.current.isModelAvailable('deepseek-v4-pro')).toBe(true);
    expect(result.current.isModelAvailable('qwen3.5-flash')).toBe(true);
    expect(result.current.isModelAvailable('hidden-chat')).toBe(false);
    expect(result.current.isModelAvailable('qwen-image-2.0')).toBe(false);
    expect(result.current.getModelLabel('custom-model:quwork:missing-one')).toBe(
      'QuWork · missing-one',
    );

    act(() => {
      useSettingsStore.getState().toggleProviderEnabled('custom:quwork', false);
    });
    expect(result.current.isModelAvailable('deepseek-v4-pro')).toBe(false);
  });
});
