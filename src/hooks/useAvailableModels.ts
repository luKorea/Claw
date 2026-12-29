import { useEffect, useMemo } from 'react';

import {
  inferModelEntry,
  inferModelModality,
} from '@/components/settings/providerCatalog';
import { useModels } from '@/hooks/useModels';
import {
  formatModelDisplayLabel,
  resolveModelSupportsThinking,
} from '@/lib/model-routing';
import {
  customProviderToModelInfos,
  resolveCustomModelSelection,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import {
  ALL_MODELS,
  ALL_PROVIDER_IDS,
  isCustomProviderId,
  MODEL_REGISTRY,
  parseCustomModelId,
  type ModelInfo,
  type StaticProviderId,
} from '@/types/providers';

export interface UseAvailableModelsReturn {
  grouped: Record<string, ModelInfo[]>;
  flat: ModelInfo[];
  configuredProviders: Set<StaticProviderId>;
  hasAvailableModels: boolean;
  firstModelId: string | null;
  isModelAvailable: (id: string) => boolean;
  getModelLabel: (id: string) => string;
}

function dynamicModelInfo(provider: StaticProviderId, id: string): ModelInfo {
  const sameProvider = MODEL_REGISTRY[provider][0];
  const groupLabel = sameProvider?.groupLabel ?? provider;
  const inferred = inferModelEntry(id);
  return {
    id,
    provider,
    label: inferred.label || id,
    family: inferred.family || id,
    supportsThinking: resolveModelSupportsThinking(id),
    supportsVision: inferred.supportsVision,
    maxContextTokens: inferred.maxContextTokens,
    groupLabel,
  };
}

function pushGrouped(grouped: Record<string, ModelInfo[]>, model: ModelInfo): void {
  const group = model.groupLabel;
  grouped[group] ??= [];
  if (!grouped[group].some((item) => item.id === model.id)) {
    grouped[group].push(model);
  }
}

export function resolveAvailableModelId(
  id: string | null | undefined,
  flat: readonly ModelInfo[],
): string | null {
  if (!id) return flat[0]?.id ?? null;
  if (flat.some((model) => model.id === id)) return id;

  if (isCustomProviderId(id)) {
    const resolved = resolveCustomModelSelection(id);
    if (resolved && flat.some((model) => model.id === resolved.modelId)) return resolved.modelId;
  }

  // 裸模型 ID 若不属于可用静态平台，尝试在自定义模型的 rawModelId 中精确匹配
  const bareMatch = flat.find(
    (model) => parseCustomModelId(model.id)?.rawModelId === id,
  );
  if (bareMatch) return bareMatch.id;

  return flat[0]?.id ?? null;
}

/**
 * 当前应用唯一的可用模型目录视图。
 *
 * 静态 Provider 只在 API Key 已配置且未被禁用时暴露模型；自定义 Provider 展开为多个
 * `custom-model:*` 引用，同时实时应用模型服务设置中的隐藏模型与追加自定义模型。
 */
export function useAvailableModels(): UseAvailableModelsReturn {
  const keys = useProviderKeysStore((state) => state.keys);
  const keysInitialized = useProviderKeysStore((state) => state.initialized);
  const refreshAllKeys = useProviderKeysStore((state) => state.refreshAll);
  const { mergedByProvider } = useModels();
  const customProviders = useCustomProvidersStore((state) => state.providers);
  const customProvidersHydrated = useCustomProvidersStore((state) => state.hydrated);
  const hydrateCustomProviders = useCustomProvidersStore((state) => state.hydrate);
  const disabledProviders = useSettingsStore((state) => state.disabledProviders);
  const providerHiddenModels = useSettingsStore((state) => state.providerHiddenModels);
  const providerCustomModels = useSettingsStore((state) => state.providerCustomModels);

  useEffect(() => {
    if (!keysInitialized) void refreshAllKeys();
  }, [keysInitialized, refreshAllKeys]);

  useEffect(() => {
    if (!customProvidersHydrated) void hydrateCustomProviders();
  }, [customProvidersHydrated, hydrateCustomProviders]);

  return useMemo<UseAvailableModelsReturn>(() => {
    const disabledSet = new Set(disabledProviders);
    const configuredProviders = new Set<StaticProviderId>(
      ALL_PROVIDER_IDS.filter(
        (provider) => keys[provider].configured && !disabledSet.has(provider),
      ),
    );
    const grouped: Record<string, ModelInfo[]> = {};

    for (const provider of ALL_PROVIDER_IDS) {
      if (!configuredProviders.has(provider)) continue;
      const hiddenIds = new Set(providerHiddenModels[provider] ?? []);
      const customIds = providerCustomModels[provider] ?? [];
      const candidateIds = Array.from(
        new Set([...mergedByProvider[provider], ...customIds]),
      );

      for (const id of candidateIds) {
        if (hiddenIds.has(id)) continue;
        const staticMeta = ALL_MODELS.find(
          (model) => model.id === id && model.provider === provider,
        );
        if (!staticMeta && inferModelModality(id) !== 'chat') continue;
        pushGrouped(grouped, staticMeta ?? dynamicModelInfo(provider, id));
      }
    }

    for (const provider of customProviders) {
      if (!provider.enabled || disabledSet.has(provider.id)) continue;
      const hiddenIds = new Set(providerHiddenModels[provider.id] ?? []);
      const customIds = providerCustomModels[provider.id] ?? [];
      const mergedIds = Array.from(new Set([...provider.modelIds, ...customIds]));
      const expandedProvider =
        mergedIds.length === provider.modelIds.length
          ? provider
          : { ...provider, modelIds: mergedIds };

      const visibleModels = customProviderToModelInfos(expandedProvider).filter(
        (model) => {
          const rawId = parseCustomModelId(model.id)?.rawModelId;
          return !(
            hiddenIds.has(model.id) ||
            (rawId !== undefined && hiddenIds.has(rawId))
          );
        },
      );

      const chatOnlyModels = visibleModels.filter((model) => {
        const rawId = parseCustomModelId(model.id)?.rawModelId ?? model.id;
        return inferModelModality(rawId) === 'chat';
      });

      const modelsToExpose =
        chatOnlyModels.length > 0 ? chatOnlyModels : visibleModels;

      for (const model of modelsToExpose) {
        pushGrouped(grouped, model);
      }
    }

    const flat = Object.values(grouped).flat();
    const availableIds = new Set(flat.map((model) => model.id));
    const availableRawCustomIds = new Set<string>();
    for (const model of flat) {
      const parsed = parseCustomModelId(model.id);
      if (parsed) {
        availableRawCustomIds.add(parsed.rawModelId);
      }
    }
    const labelById = new Map(flat.map((model) => [model.id, model.label]));

    return {
      grouped,
      flat,
      configuredProviders,
      hasAvailableModels: flat.length > 0,
      firstModelId: flat[0]?.id ?? null,
      isModelAvailable: (id: string) => {
        if (availableIds.has(id)) return true;
        if (availableRawCustomIds.has(id)) return true;
        const resolved = resolveCustomModelSelection(id);
        return resolved ? availableIds.has(resolved.modelId) : false;
      },
      getModelLabel: (id: string) =>
        labelById.get(id) ?? (id ? formatModelDisplayLabel(id) : ''),
    };
  }, [
    customProviders,
    disabledProviders,
    keys,
    mergedByProvider,
    providerCustomModels,
    providerHiddenModels,
  ]);
}
