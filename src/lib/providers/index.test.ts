import { beforeEach, describe, expect, it } from 'vitest';

import {
  PROVIDER_ADAPTERS,
  selectAdapter,
} from '@/lib/providers';
import { CustomProviderAdapter } from '@/lib/providers/custom';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';

describe('lib/providers/selectAdapter', () => {
  beforeEach(() => {
    resetCustomProvidersStoreForTest();
    useSettingsStore.setState({
      disabledProviders: [],
      providerBaseUrlOverrides: {},
    });
  });

  it('无 Base URL 覆盖或覆盖地址与官方默认一致时返回内置单例 adapter', () => {
    expect(selectAdapter('deepseek')).toBe(PROVIDER_ADAPTERS.deepseek);
    expect(selectAdapter('anthropic')).toBe(PROVIDER_ADAPTERS.anthropic);

    useSettingsStore.setState({
      providerBaseUrlOverrides: {
        deepseek: 'https://api.deepseek.com///',
        openai: 'https://api.openai.com/v1/',
      },
    });

    expect(selectAdapter('deepseek')).toBe(PROVIDER_ADAPTERS.deepseek);
    expect(selectAdapter('openai')).toBe(PROVIDER_ADAPTERS.openai);
  });

  it('内置 Provider 配置不同 providerBaseUrlOverrides 时返回指向覆盖地址的 CustomProviderAdapter', () => {
    useSettingsStore.setState({
      providerBaseUrlOverrides: {
        deepseek: 'https://llm.quwork.cn/v1/',
        anthropic: 'https://proxy.example.com/anthropic',
        minimaxi: 'https://mm-proxy.example.com/anthropic/',
        openai: 'https://oai-relay.example.com/v1',
      },
    });

    const deepseekOverride = selectAdapter('deepseek');
    expect(deepseekOverride).toBeInstanceOf(CustomProviderAdapter);
    expect(deepseekOverride.baseUrl).toBe('https://llm.quwork.cn/v1');
    expect(deepseekOverride.id).toBe('deepseek');

    const anthropicOverride = selectAdapter('anthropic');
    expect(anthropicOverride).toBeInstanceOf(CustomProviderAdapter);
    expect(anthropicOverride.baseUrl).toBe('https://proxy.example.com/anthropic');

    const minimaxiOverride = selectAdapter('minimaxi');
    expect(minimaxiOverride).toBeInstanceOf(CustomProviderAdapter);
    expect(minimaxiOverride.baseUrl).toBe('https://mm-proxy.example.com/anthropic');

    const openaiOverride = selectAdapter('openai');
    expect(openaiOverride).toBeInstanceOf(CustomProviderAdapter);
    expect(openaiOverride.baseUrl).toBe('https://oai-relay.example.com/v1');
  });

  it('自定义 Provider 被 disabledProviders 禁用时 selectAdapter 抛错拒绝调用', () => {
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:relay',
          name: 'Relay',
          protocol: 'openai-compatible',
          baseUrl: 'https://relay.example.com/v1',
          modelIds: ['gpt-4o'],
          selectedModelId: 'gpt-4o',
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

    expect(selectAdapter('custom:relay')).toBeInstanceOf(CustomProviderAdapter);

    useSettingsStore.setState({
      disabledProviders: ['custom:relay'],
    });

    expect(() => selectAdapter('custom:relay')).toThrow(/已禁用/);
  });
});
