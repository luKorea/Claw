import {
  BUILTIN_PROVIDER_META,
  inferModelEntry,
  inferModelModality,
} from '@/components/settings/providerCatalog';
import {
  getCustomProvider,
  getFirstEnabledCustomModel,
  listEnabledCustomProviders,
  normalizeBaseUrl,
  resolveCustomModelSelection,
  type CustomProvider,
} from '@/stores/customProviders';
import { useModelsStore } from '@/stores/models';
import { useSettingsStore } from '@/stores/settings';
import {
  ALL_PROVIDER_IDS,
  MODEL_REGISTRY,
  PROVIDERS,
  getFirstModelForProvider,
  getModelInfo,
  getProviderOfModel,
  isCustomModelId,
  isCustomProviderId,
  isStaticProviderId,
  makeCustomModelId,
  migrateLegacyModelId,
  parseCustomModelId,
  type ProviderId,
  type StaticProviderId,
} from '@/types/providers';

export interface ResolvedRuntimeTarget {
  conversationModel: string;
  requestModel: string;
  provider: ProviderId;
  providerLabel: string;
  endpointLabel: string;
  supportsThinking: boolean;
}

/** 从 URL 中提取用于错误提示与状态展示的主机名（含非默认端口）。 */
function extractEndpointHost(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).host;
  } catch {
    return trimmed;
  }
}

/** 判断指定 Provider（内置或自定义）是否已在设置中被用户禁用。 */
export function isProviderDisabled(providerId: string): boolean {
  const id = providerId.trim();
  if (!id) return false;
  return useSettingsStore.getState().disabledProviders.includes(id);
}

/** 从已配置 API Key 的内置 Provider 集合中剔除被用户禁用的平台。 */
export function filterEnabledStaticProviders(
  configured: Iterable<StaticProviderId>,
): Set<StaticProviderId> {
  const disabled = new Set(useSettingsStore.getState().disabledProviders);
  const enabled = new Set<StaticProviderId>();
  for (const provider of configured) {
    if (isStaticProviderId(provider) && !disabled.has(provider)) {
      enabled.add(provider);
    }
  }
  return enabled;
}

/**
 * 解析非自定义模型 ID 归属的内置静态 Provider。
 * 依次检查静态注册表（ALL_MODELS）、用户追加的 `providerCustomModels`、动态拉取缓存与前缀推断。
 * 传入 `enabledStaticProviders` 时仅匹配其中允许的平台，避免被已禁用平台劫持。
 */
export function resolveStaticProviderOfModel(
  modelId: string,
  enabledStaticProviders?: ReadonlySet<StaticProviderId>,
): StaticProviderId | null {
  const trimmed = modelId.trim();
  if (!trimmed || isCustomModelId(trimmed) || isCustomProviderId(trimmed)) {
    return null;
  }

  const isAllowed = (provider: StaticProviderId): boolean =>
    enabledStaticProviders ? enabledStaticProviders.has(provider) : true;

  const staticInfo = getModelInfo(trimmed);
  if (
    staticInfo &&
    isStaticProviderId(staticInfo.provider) &&
    isAllowed(staticInfo.provider)
  ) {
    return staticInfo.provider;
  }

  const { providerCustomModels } = useSettingsStore.getState();
  for (const provider of ALL_PROVIDER_IDS) {
    if (!isAllowed(provider)) continue;
    if ((providerCustomModels[provider] ?? []).includes(trimmed)) {
      return provider;
    }
  }

  const byProvider = useModelsStore.getState().byProvider;
  for (const provider of ALL_PROVIDER_IDS) {
    if (!isAllowed(provider)) continue;
    if (byProvider[provider]?.ids.includes(trimmed)) {
      return provider;
    }
  }

  const inferred = getProviderOfModel(trimmed);
  if (inferred && isAllowed(inferred)) {
    return inferred;
  }

  return null;
}

/** 获取指定 Provider 当前真实生效的展示名与 API Base URL（优先读取自定义镜像地址覆盖）。 */
export function getEffectiveProviderEndpoint(provider: ProviderId): {
  providerLabel: string;
  baseUrl: string;
} {
  if (isCustomProviderId(provider)) {
    const customProvider = getCustomProvider(provider);
    return {
      providerLabel: customProvider?.name || provider,
      baseUrl: normalizeBaseUrl(customProvider?.baseUrl ?? ''),
    };
  }

  const meta = BUILTIN_PROVIDER_META[provider];
  const override =
    useSettingsStore.getState().providerBaseUrlOverrides[provider]?.trim() ?? '';
  return {
    providerLabel: meta?.label ?? PROVIDERS[provider].label,
    baseUrl: normalizeBaseUrl(override || meta.defaultBaseUrl),
  };
}

/**
 * 统一解析指定模型是否支持深度思考/推理能力（单一事实源）：
 * - 自定义模型 / 自定义服务商：综合 `provider.supportsThinking || inferModelEntry(rawModelId).supportsThinking`（非对话模态恒为 `false`）
 * - 静态 / 动态模型：优先查静态注册表，否则回退 `inferModelEntry(rawModelId).supportsThinking`
 */
export function resolveModelSupportsThinking(
  modelId: string | null | undefined,
): boolean {
  const trimmed = modelId?.trim() ?? '';
  if (!trimmed) return false;

  if (isCustomModelId(trimmed)) {
    const parsed = parseCustomModelId(trimmed);
    if (!parsed) return false;
    if (inferModelModality(parsed.rawModelId) !== 'chat') return false;
    const provider = getCustomProvider(parsed.providerId);
    return (
      Boolean(provider?.supportsThinking) ||
      inferModelEntry(parsed.rawModelId).supportsThinking
    );
  }

  if (isCustomProviderId(trimmed)) {
    const provider = getCustomProvider(trimmed);
    if (!provider) return false;
    const rawId = provider.selectedModelId || provider.modelIds[0] || '';
    if (rawId && inferModelModality(rawId) !== 'chat') return false;
    return (
      Boolean(provider.supportsThinking) ||
      (rawId ? inferModelEntry(rawId).supportsThinking : false)
    );
  }

  const normalized = migrateLegacyModelId(trimmed);
  if (inferModelModality(normalized) !== 'chat') return false;

  const staticInfo = getModelInfo(normalized);
  if (staticInfo) return staticInfo.supportsThinking;

  if (inferModelEntry(normalized).supportsThinking) return true;

  // 若裸模型 ID 属于某个启用的自定义服务商且该服务商显式开启了 supportsThinking，则同步继承
  const { providerCustomModels } = useSettingsStore.getState();
  for (const provider of listEnabledCustomProviders()) {
    const extraIds = providerCustomModels[provider.id] ?? [];
    if (provider.modelIds.includes(normalized) || extraIds.includes(normalized)) {
      return Boolean(provider.supportsThinking);
    }
  }

  return false;
}

function buildStaticTarget(
  modelId: string,
  provider: StaticProviderId,
): ResolvedRuntimeTarget {
  const { providerLabel, baseUrl } = getEffectiveProviderEndpoint(provider);
  const normalizedId = migrateLegacyModelId(modelId);
  return {
    conversationModel: normalizedId,
    requestModel: normalizedId,
    provider,
    providerLabel,
    endpointLabel: extractEndpointHost(baseUrl) || baseUrl,
    supportsThinking: resolveModelSupportsThinking(normalizedId),
  };
}

function buildCustomTarget(
  provider: CustomProvider,
  rawModelId: string,
  conversationModel?: string,
): ResolvedRuntimeTarget {
  const baseUrl = normalizeBaseUrl(provider.baseUrl);
  const isChat = inferModelModality(rawModelId) === 'chat';
  return {
    conversationModel:
      conversationModel ?? makeCustomModelId(provider.id, rawModelId),
    requestModel: rawModelId,
    provider: provider.id,
    providerLabel: provider.name,
    endpointLabel: extractEndpointHost(baseUrl) || baseUrl,
    supportsThinking:
      isChat &&
      (Boolean(provider.supportsThinking) ||
        inferModelEntry(rawModelId).supportsThinking),
  };
}

function resolveBareModelInCustomProviders(
  rawModelId: string,
): ResolvedRuntimeTarget | null {
  const { providerCustomModels } = useSettingsStore.getState();
  for (const provider of listEnabledCustomProviders()) {
    const extraIds = providerCustomModels[provider.id] ?? [];
    if (provider.modelIds.includes(rawModelId) || extraIds.includes(rawModelId)) {
      return buildCustomTarget(provider, rawModelId);
    }
  }
  return null;
}

function resolveFirstStaticFallback(
  enabledStatic: ReadonlySet<StaticProviderId>,
): ResolvedRuntimeTarget | null {
  const { providerHiddenModels, providerCustomModels } =
    useSettingsStore.getState();

  for (const provider of ALL_PROVIDER_IDS) {
    if (!enabledStatic.has(provider)) continue;
    const hidden = new Set(providerHiddenModels[provider] ?? []);
    const visibleRegistry = MODEL_REGISTRY[provider].find(
      (model) => !hidden.has(model.id),
    );
    if (visibleRegistry) {
      return buildStaticTarget(visibleRegistry.id, provider);
    }
    const visibleCustom = (providerCustomModels[provider] ?? []).find(
      (id) => !hidden.has(id),
    );
    if (visibleCustom) {
      return buildStaticTarget(visibleCustom, provider);
    }
    const fallback = getFirstModelForProvider(provider);
    if (fallback) {
      return buildStaticTarget(fallback.id, provider);
    }
  }

  return null;
}

/**
 * 统一运行时模型路由解析器（单一事实源）：
 * 1. 先剔除被禁用的内置静态 Provider；
 * 2. 优先解析 `custom-model:*` / `custom:*`；
 * 3. 若命中已配置且启用的内置静态 Provider（静态表 / 自定义追加模型 / 动态目录 / 前缀），直连该平台；
 * 4. 若为裸模型 ID 且未命中启用静态平台，遍历已启用且未禁用的自定义 Provider（含追加模型）精准匹配；
 * 5. 否则回退到首个可用内置静态平台或首个可用自定义平台，绝不路由到已禁用平台。
 */
export function resolveRuntimeTarget(
  preferredModel: string | null | undefined,
  configuredStaticProviders: Iterable<StaticProviderId>,
): ResolvedRuntimeTarget | null {
  const enabledStatic = filterEnabledStaticProviders(configuredStaticProviders);
  const preferred = preferredModel?.trim() ?? '';

  if (preferred) {
    // Step 1: 显式自定义模型或自定义 Provider
    if (isCustomModelId(preferred) || isCustomProviderId(preferred)) {
      const customSelection = resolveCustomModelSelection(preferred);
      if (customSelection) {
        return buildCustomTarget(
          customSelection.provider,
          customSelection.rawModelId,
          customSelection.modelId,
        );
      }
    } else {
      // Step 2: 匹配已配置且未禁用的静态内置 Provider
      const staticProvider = resolveStaticProviderOfModel(preferred, enabledStatic);
      if (staticProvider) {
        return buildStaticTarget(preferred, staticProvider);
      }

      // Step 3: 裸模型 ID 在已启用且未禁用的自定义 Provider 中精确匹配
      const bareCustomTarget = resolveBareModelInCustomProviders(preferred);
      if (bareCustomTarget) {
        return bareCustomTarget;
      }
    }
  }

  // Step 4: 回退至首个可用内置静态平台或首个可用自定义平台
  const staticFallback = resolveFirstStaticFallback(enabledStatic);
  if (staticFallback) return staticFallback;

  const firstCustom = getFirstEnabledCustomModel();
  if (firstCustom) {
    return buildCustomTarget(
      firstCustom.provider,
      firstCustom.rawModelId,
      firstCustom.modelId,
    );
  }

  return null;
}

/** 将内部模型 ID 格式化为面向用户展示的友好名称（彻底隐藏 custom-model UUID 前缀）。 */
export function formatModelDisplayLabel(
  modelId: string | null | undefined,
): string {
  const trimmed = modelId?.trim() ?? '';
  if (!trimmed) return 'Claw';

  if (isCustomModelId(trimmed)) {
    const parsed = parseCustomModelId(trimmed);
    if (parsed) {
      const provider = getCustomProvider(parsed.providerId);
      if (provider?.name) {
        return `${provider.name} · ${parsed.rawModelId}`;
      }
      return parsed.rawModelId;
    }
  }

  if (isCustomProviderId(trimmed)) {
    const provider = getCustomProvider(trimmed);
    if (provider) {
      return provider.selectedModelId
        ? `${provider.name} · ${provider.selectedModelId}`
        : provider.name;
    }
    return trimmed;
  }

  return getModelInfo(trimmed)?.label ?? trimmed;
}

/**
 * 为聊天错误补充当前请求的 Provider 与目标端点主机名，
 * 避免用户看到裸 401/402/404 报错却不知道实际打到了哪个平台或地址。
 */
export function formatProviderChatError(
  rawMessage: string,
  provider: ProviderId,
  requestModel?: string,
): string {
  const message = rawMessage.trim() || '请求失败';
  const { providerLabel, baseUrl } = getEffectiveProviderEndpoint(provider);
  const host = extractEndpointHost(baseUrl);
  const lower = message.toLowerCase();

  if (
    (host && lower.includes(host.toLowerCase())) ||
    (baseUrl && lower.includes(baseUrl.toLowerCase()))
  ) {
    return message;
  }

  const prefix = host ? `[${providerLabel} · ${host}]` : `[${providerLabel}]`;
  if (message.startsWith(prefix)) {
    return message;
  }

  const modelTrimmed = requestModel?.trim() ?? '';
  if (modelTrimmed && !lower.includes(modelTrimmed.toLowerCase())) {
    return `${prefix} (${modelTrimmed}) ${message}`;
  }

  return `${prefix} ${message}`;
}
