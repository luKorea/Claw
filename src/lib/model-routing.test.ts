import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { useSettings } from '@/hooks/useSettings';
import {
  filterEnabledStaticProviders,
  formatModelDisplayLabel,
  formatProviderChatError,
  getEffectiveProviderEndpoint,
  isProviderDisabled,
  resolveRuntimeTarget,
  resolveStaticProviderOfModel,
} from '@/lib/model-routing';
import { resetArenaStoreForTest, useArenaStore } from '@/stores/arena';
import { useChatStore } from '@/stores/chat';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import { useModelsStore, type ProviderModelState } from '@/stores/models';
import { useProviderKeysStore, type ProviderKeyState } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { StaticProviderId } from '@/types/providers';

const mockedInvoke = vi.mocked(invoke);

function makeCustomProvider(overrides: Partial<CustomProvider> = {}): CustomProvider {
  return {
    id: 'custom:quwork',
    name: 'QuWork',
    protocol: 'openai-compatible',
    baseUrl: 'https://llm.quwork.cn/v1',
    modelIds: ['deepseek-v4-pro', 'qwen3.5-flash'],
    selectedModelId: 'deepseek-v4-pro',
    enabled: true,
    supportsThinking: true,
    supportsTools: true,
    streamMode: 'auto',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function emptyModelState(): ProviderModelState {
  return { ids: [], loading: false, error: null, fetchedAt: null };
}

function resetModelsStore(): void {
  useModelsStore.setState({
    byProvider: {
      anthropic: emptyModelState(),
      deepseek: emptyModelState(),
      openai: emptyModelState(),
      minimaxi: emptyModelState(),
    },
  });
}

describe('lib/model-routing', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetCustomProvidersStoreForTest();
    resetArenaStoreForTest();
    useChatStore.getState().clear();
    resetModelsStore();
    useSettingsStore.setState({
      disabledProviders: [],
      providerHiddenModels: {},
      providerCustomModels: {},
      providerBaseUrlOverrides: {},
    });
  });

  describe('isProviderDisabled & filterEnabledStaticProviders', () => {
    it('按 disabledProviders 判断禁用状态并过滤已配置内置平台', () => {
      useSettingsStore.setState({
        disabledProviders: ['deepseek', 'custom:quwork'],
      });

      expect(isProviderDisabled('deepseek')).toBe(true);
      expect(isProviderDisabled('custom:quwork')).toBe(true);
      expect(isProviderDisabled('openai')).toBe(false);

      const enabled = filterEnabledStaticProviders(['deepseek', 'openai', 'anthropic']);
      expect(Array.from(enabled)).toEqual(['openai', 'anthropic']);
    });
  });

  describe('resolveStaticProviderOfModel', () => {
    it('支持 ALL_MODELS、providerCustomModels 与前缀推断，并遵守 enabledStaticProviders', () => {
      useSettingsStore.setState({
        providerCustomModels: {
          openai: ['my-custom-oai-model'],
        },
      });

      expect(resolveStaticProviderOfModel('claude-sonnet-4-6')).toBe('anthropic');
      expect(resolveStaticProviderOfModel('my-custom-oai-model')).toBe('openai');
      expect(resolveStaticProviderOfModel('deepseek-v4-pro')).toBe('deepseek');

      const enabledOnlyOpenAI = new Set<StaticProviderId>(['openai']);
      expect(resolveStaticProviderOfModel('deepseek-v4-pro', enabledOnlyOpenAI)).toBeNull();
      expect(resolveStaticProviderOfModel('my-custom-oai-model', enabledOnlyOpenAI)).toBe(
        'openai',
      );
    });
  });

  describe('getEffectiveProviderEndpoint', () => {
    it('内置平台优先返回 providerBaseUrlOverrides，否则返回官方默认地址', () => {
      expect(getEffectiveProviderEndpoint('deepseek')).toEqual({
        providerLabel: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
      });

      useSettingsStore.setState({
        providerBaseUrlOverrides: {
          deepseek: 'https://relay.example.com/v1///',
        },
      });

      expect(getEffectiveProviderEndpoint('deepseek')).toEqual({
        providerLabel: 'DeepSeek',
        baseUrl: 'https://relay.example.com/v1',
      });
    });

    it('自定义平台返回其名称与标准化 baseUrl', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider({ baseUrl: 'https://llm.quwork.cn/v1/' })],
        hydrated: true,
      });

      expect(getEffectiveProviderEndpoint('custom:quwork')).toEqual({
        providerLabel: 'QuWork',
        baseUrl: 'https://llm.quwork.cn/v1',
      });
    });
  });

  describe('resolveRuntimeTarget', () => {
    it('Step 1: 解析 custom-model:* 与 custom:*，支持 providerCustomModels 追加模型且尊重 disabledProviders', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });
      useSettingsStore.setState({
        providerCustomModels: {
          'custom:quwork': ['glm-5-plus'],
        },
      });

      const direct = resolveRuntimeTarget('custom-model:quwork:glm-5-plus', []);
      expect(direct).toEqual({
        conversationModel: 'custom-model:quwork:glm-5-plus',
        requestModel: 'glm-5-plus',
        provider: 'custom:quwork',
        providerLabel: 'QuWork',
        endpointLabel: 'llm.quwork.cn',
        supportsThinking: true,
      });

      const byProvider = resolveRuntimeTarget('custom:quwork', []);
      expect(byProvider?.conversationModel).toBe('custom-model:quwork:deepseek-v4-pro');
      expect(byProvider?.requestModel).toBe('deepseek-v4-pro');

      // 禁用自定义平台后绝不再命中它
      useSettingsStore.setState({
        disabledProviders: ['custom:quwork'],
      });
      expect(resolveRuntimeTarget('custom-model:quwork:glm-5-plus', [])).toBeNull();
    });

    it('Step 3: 禁用官方 DeepSeek 后，裸模型 ID deepseek-v4-pro 自动路由到匹配的自定义平台而非被官方 DeepSeek 劫持', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });
      useSettingsStore.setState({
        disabledProviders: ['deepseek'],
        providerCustomModels: {
          'custom:quwork': ['qwen3.5-extra'],
        },
      });

      const target = resolveRuntimeTarget('deepseek-v4-pro', ['deepseek']);
      expect(target).toEqual({
        conversationModel: 'custom-model:quwork:deepseek-v4-pro',
        requestModel: 'deepseek-v4-pro',
        provider: 'custom:quwork',
        providerLabel: 'QuWork',
        endpointLabel: 'llm.quwork.cn',
        supportsThinking: true,
      });

      const extraTarget = resolveRuntimeTarget('qwen3.5-extra', ['deepseek']);
      expect(extraTarget?.conversationModel).toBe('custom-model:quwork:qwen3.5-extra');
      expect(extraTarget?.provider).toBe('custom:quwork');
    });

    it('Step 4: 首选内置平台被禁用时回退到可用自定义平台，绝不返回已禁用平台', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });
      useSettingsStore.setState({
        disabledProviders: ['deepseek'],
      });

      const target = resolveRuntimeTarget('deepseek-chat', ['deepseek']);
      expect(target).toEqual({
        conversationModel: 'custom-model:quwork:deepseek-v4-pro',
        requestModel: 'deepseek-v4-pro',
        provider: 'custom:quwork',
        providerLabel: 'QuWork',
        endpointLabel: 'llm.quwork.cn',
        supportsThinking: true,
      });

      // 所有平台均被禁用时返回 null
      useSettingsStore.setState({
        disabledProviders: ['deepseek', 'custom:quwork'],
      });
      expect(resolveRuntimeTarget('deepseek-chat', ['deepseek'])).toBeNull();
    });
  });

  describe('formatModelDisplayLabel', () => {
    it('将 custom-model / custom / 静态模型 / 空值格式化为清晰展示名称', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });

      expect(formatModelDisplayLabel('custom-model:quwork:deepseek-v4-pro')).toBe(
        'QuWork · deepseek-v4-pro',
      );
      expect(formatModelDisplayLabel('custom-model:missing:qwen3.5-flash')).toBe(
        'qwen3.5-flash',
      );
      expect(formatModelDisplayLabel('custom:quwork')).toBe(
        'QuWork · deepseek-v4-pro',
      );
      expect(formatModelDisplayLabel('claude-sonnet-4-6')).toBe('Claude Sonnet 4.6');
      expect(formatModelDisplayLabel('unknown-model')).toBe('unknown-model');
      expect(formatModelDisplayLabel('')).toBe('Claw');
      expect(formatModelDisplayLabel(null)).toBe('Claw');
      expect(formatModelDisplayLabel(undefined)).toBe('Claw');
    });
  });

  describe('formatProviderChatError', () => {
    it('未包含主机名时添加 [providerLabel · host] 前缀；已包含主机名时不重复添加', () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });

      expect(
        formatProviderChatError('DeepSeek API 402: Insufficient Balance', 'deepseek'),
      ).toBe('[DeepSeek · api.deepseek.com] DeepSeek API 402: Insufficient Balance');

      expect(
        formatProviderChatError(
          'HTTP 402 Insufficient Balance',
          'deepseek',
          'deepseek-chat',
        ),
      ).toBe(
        '[DeepSeek · api.deepseek.com] (deepseek-chat) HTTP 402 Insufficient Balance',
      );

      // 使用覆盖 Base URL 时反映真实目标主机
      useSettingsStore.setState({
        providerBaseUrlOverrides: {
          deepseek: 'https://mirror.example.com:8443/v1',
        },
      });
      expect(formatProviderChatError('HTTP 401 Unauthorized', 'deepseek')).toBe(
        '[DeepSeek · mirror.example.com:8443] HTTP 401 Unauthorized',
      );

      // 原始错误已经包含目标主机或 URL 时保持原样不重复前缀
      const withHost =
        'Custom provider HTTP 404 (https://llm.quwork.cn/v1/chat/completions): model not found';
      expect(formatProviderChatError(withHost, 'custom:quwork')).toBe(withHost);
    });
  });

  describe('下游消费者集成：useSettings / useChatStore.removeMessage / useArenaStore', () => {
    it('useSettings().configuredProviders 自动排除 disabledProviders', () => {
      const makeKey = (configured: boolean): ProviderKeyState => ({
        configured,
        preview: configured ? '…1234' : null,
        metadataKnown: true,
        loading: false,
        saving: false,
        error: null,
      });
      useProviderKeysStore.setState({
        initialized: true,
        keys: {
          anthropic: makeKey(false),
          deepseek: makeKey(true),
          openai: makeKey(true),
          minimaxi: makeKey(false),
        },
      });
      useSettingsStore.setState({
        disabledProviders: ['deepseek'],
      });

      const { result } = renderHook(() => useSettings());
      expect(Array.from(result.current.configuredProviders)).toEqual(['openai']);
    });

    it('useChatStore.removeMessage 在分支对话中删除失败空占位后自动回退到已有兄弟分支', () => {
      useChatStore.getState().setConversation('c1', [
        {
          id: 'u1',
          parentId: null,
          role: 'user',
          content: [{ type: 'text', text: 'hi' }],
          createdAt: 1,
        },
        {
          id: 'a1',
          parentId: 'u1',
          role: 'assistant',
          content: [{ type: 'text', text: 'old reply' }],
          createdAt: 2,
        },
      ]);
      useChatStore.getState().appendMessage({
        id: 'a2',
        parentId: 'u1',
        role: 'assistant',
        content: [],
        streaming: true,
        createdAt: 3,
      });

      expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['u1', 'a2']);

      useChatStore.getState().removeMessage('a2');
      expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['u1', 'a1']);
      expect(useChatStore.getState().allMessages.map((m) => m.id)).toEqual(['u1', 'a1']);
    });

    it('useArenaStore.runAll 拒绝已禁用内置平台并正确将裸模型路由至可用自定义平台', async () => {
      useCustomProvidersStore.setState({
        providers: [makeCustomProvider()],
        hydrated: true,
      });
      useSettingsStore.setState({
        disabledProviders: ['deepseek'],
      });
      useArenaStore.getState().setModels(['deepseek-chat', 'deepseek-v4-pro']);

      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'get_api_key') {
          const provider = (args as { provider?: string } | undefined)?.provider;
          if (provider === 'custom:quwork') {
            throw new Error('HTTP 401 invalid_api_key');
          }
          throw new Error(`unexpected provider: ${String(provider)}`);
        }
        return undefined;
      });

      await useArenaStore.getState().runAll('测试 Arena 路由');

      const { columns } = useArenaStore.getState();
      // 第一列 deepseek-chat 所属 DeepSeek 已禁用，直接报错且不发起 get_api_key('deepseek')
      expect(columns[0]?.status).toBe('error');
      expect(columns[0]?.error).toMatch(/已禁用/);
      // 第二列裸模型 deepseek-v4-pro 自动路由到 custom:quwork 并带 [QuWork · llm.quwork.cn] 诊断前缀
      expect(columns[1]?.status).toBe('error');
      expect(columns[1]?.error).toContain('[QuWork · llm.quwork.cn]');
    });
  });
});
