/**
 * Provider Adapter 工厂 (v1.1+)
 *
 * 维护静态 ProviderAdapter 单例 + 快捷选择函数。
 */

import { BUILTIN_PROVIDER_META } from '@/components/settings/providerCatalog';
import { anthropicAdapter } from '@/lib/providers/anthropic';
import { deepseekAdapter } from '@/lib/providers/deepseek';
import { openaiAdapter } from '@/lib/providers/openai';
import { minimaxiAdapter } from '@/lib/providers/minimaxi';
import { CustomProviderAdapter } from '@/lib/providers/custom';
import {
  getCustomProvider,
  normalizeBaseUrl,
  type CustomProviderProtocol,
} from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import type { ProviderAdapter } from '@/lib/providers/types';
import {
  MODEL_REGISTRY,
  isCustomProviderId,
  type CustomProviderId,
  type ProviderId,
  type StaticProviderId,
} from '@/types/providers';

export const PROVIDER_ADAPTERS: Record<StaticProviderId, ProviderAdapter> = {
  anthropic: anthropicAdapter,
  deepseek: deepseekAdapter,
  openai: openaiAdapter,
  minimaxi: minimaxiAdapter,
};

/**
 * 为指定 Provider 选择运行时 Adapter：
 * - 自定义 Provider 走 `CustomProviderAdapter` 并校验启用与未禁用状态；
 * - 内置 Provider 若配置了不同于官方默认地址的 `providerBaseUrlOverrides`，
 *   动态构造 `CustomProviderAdapter` 经 Rust `stream_custom_provider` 发起请求，绕过 WKWebView CORS。
 */
export function selectAdapter(provider: ProviderId): ProviderAdapter {
  const { disabledProviders, providerBaseUrlOverrides } =
    useSettingsStore.getState();

  if (isCustomProviderId(provider)) {
    const customProvider = getCustomProvider(provider);
    if (
      !customProvider ||
      !customProvider.enabled ||
      disabledProviders.includes(provider)
    ) {
      throw new Error(`自定义模型不存在或已禁用: ${provider}`);
    }
    return new CustomProviderAdapter(customProvider);
  }

  const rawOverride = providerBaseUrlOverrides[provider]?.trim() ?? '';
  if (rawOverride) {
    const normalizedOverride = normalizeBaseUrl(rawOverride);
    const meta = BUILTIN_PROVIDER_META[provider];
    const normalizedDefault = normalizeBaseUrl(meta.defaultBaseUrl);
    if (
      normalizedOverride &&
      normalizedOverride.toLowerCase() !== normalizedDefault.toLowerCase()
    ) {
      const defaultModels = MODEL_REGISTRY[provider].map((model) => model.id);
      const protocol: CustomProviderProtocol =
        provider === 'anthropic' || provider === 'minimaxi'
          ? 'anthropic-compatible'
          : 'openai-compatible';
      return new CustomProviderAdapter({
        // 复用 CustomProviderAdapter 经 Rust 桥接请求覆盖端点，运行时只依赖 protocol/baseUrl/streamMode
        id: provider as unknown as CustomProviderId,
        name: meta.label,
        protocol,
        baseUrl: normalizedOverride,
        modelIds: defaultModels,
        selectedModelId: defaultModels[0] ?? '',
        enabled: true,
        supportsThinking: true,
        supportsTools: true,
        streamMode: 'auto',
        createdAt: 0,
        updatedAt: 0,
      });
    }
  }

  return PROVIDER_ADAPTERS[provider];
}

export {
  mergeStreamUsage,
  type ProviderAdapter,
  type AdapterEvent,
  type AdapterRequest,
  type AdapterMessage,
  type AdapterThinkingBlock,
} from './types';
export { buildAdapterMessages, chatMessageToAdapter } from './messages';
export { resolveAnthropicMaxTokens } from './anthropic';
