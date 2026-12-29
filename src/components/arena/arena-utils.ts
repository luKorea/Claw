/**
 * Multi-Model Arena 纯工具函数与模型目录聚合
 */

import { setApiKey } from '@/lib/keyring';
import {
  normalizeBaseUrl,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import {
  ALL_MODELS,
  getModelInfo,
  makeCustomModelId,
  parseCustomModelId,
  type ModelInfo,
} from '@/types/providers';
import type { ArenaColumnState, LocalModelDiscovery, LocalModelRuntime } from '@/types/workstation';

export const MIN_ARENA_COLUMNS = 2;
export const MAX_ARENA_COLUMNS = 4;
export const DEFAULT_ARENA_THINKING_BUDGET = 8_000;

export interface ArenaModelOption {
  /** 存入 ArenaColumnState.model 的模型标识（已配置模型 ID 或本地模型标识） */
  id: string;
  /** 面向用户展示的名称 */
  label: string;
  /** 分组标签（Anthropic / OpenAI / MiniMax / DeepSeek / 自定义 / Ollama / LM Studio） */
  group: string;
  /** 模型来源分类 */
  source: 'configured' | 'local' | 'catalog';
  /** 是否支持 Thinking 块 */
  supportsThinking: boolean;
  /** 若为本地探测模型，附带其运行环境元数据 */
  localDiscovery?: {
    runtime: LocalModelRuntime;
    baseUrl: string;
    rawModelName: string;
    allModels: string[];
  };
}

export interface ProviderMonogram {
  /** 1–2 字符的紧凑提供商缩写，如 A / O / D / M / OL / LM */
  code: string;
  /** 语义化柔和色阶边框与底色类名 */
  toneClass: string;
}

export interface GroupedArenaCatalogSection {
  group: string;
  options: ArenaModelOption[];
}

/** 获取本地运行时可读名称。 */
export function getLocalRuntimeLabel(runtime: LocalModelRuntime): string {
  return runtime === 'ollama' ? 'Ollama' : 'LM Studio';
}

/** 构造可供 Arena 顶部栏与列选择器使用的完整模型目录（已配置 + 本机探测 + 兜底目录）。 */
export function buildArenaModelCatalog(
  configuredFlat: readonly ModelInfo[],
  localModels: readonly LocalModelDiscovery[],
  currentColumnModels: readonly string[],
): ArenaModelOption[] {
  const options: ArenaModelOption[] = [];
  const seenIds = new Set<string>();

  const pushOption = (opt: ArenaModelOption) => {
    if (seenIds.has(opt.id)) return;
    seenIds.add(opt.id);
    options.push(opt);
  };

  // 1. 已配置云端与自定义模型
  for (const model of configuredFlat) {
    pushOption({
      id: model.id,
      label: model.label,
      group: model.groupLabel,
      source: 'configured',
      supportsThinking: model.supportsThinking,
    });
  }

  // 2. 本机自动探测的 Ollama / LM Studio 模型
  const customProviders = useCustomProvidersStore.getState().providers.filter(Boolean);
  for (const discovery of localModels) {
    if (!discovery.available || discovery.models.length === 0) continue;
    const normalizedUrl = normalizeBaseUrl(discovery.baseUrl);
    const matchedProvider = customProviders.find(
      (p) => p.enabled && normalizeBaseUrl(p.baseUrl) === normalizedUrl,
    );
    const runtimeLabel = getLocalRuntimeLabel(discovery.runtime);

    for (const rawModelName of discovery.models) {
      const boundId =
        matchedProvider && matchedProvider.modelIds.includes(rawModelName)
          ? makeCustomModelId(matchedProvider.id, rawModelName)
          : `${discovery.runtime}:${rawModelName}`;

      if (seenIds.has(boundId)) continue;
      pushOption({
        id: boundId,
        label: rawModelName,
        group: `${runtimeLabel} 本地`,
        source: 'local',
        supportsThinking: false,
        localDiscovery: {
          runtime: discovery.runtime,
          baseUrl: discovery.baseUrl,
          rawModelName,
          allModels: discovery.models,
        },
      });
    }
  }

  // 3. 若用户尚未配置任何 Key，保留常用目录兜底以支持预览和预设体验
  if (configuredFlat.length === 0) {
    const fallbackIds = [
      'claude-sonnet-4-6',
      'gpt-5',
      'MiniMax-M2.7',
      'deepseek-reasoner',
      'claude-opus-4-8',
      'gpt-5-mini',
    ];
    for (const id of fallbackIds) {
      const meta = getModelInfo(id) ?? ALL_MODELS.find((m) => m.id === id);
      if (!meta) continue;
      pushOption({
        id: meta.id,
        label: meta.label,
        group: meta.groupLabel,
        source: 'catalog',
        supportsThinking: meta.supportsThinking,
      });
    }
  }

  // 4. 确保当前列中正在使用的模型始终出现在模型目录中
  for (const colModel of currentColumnModels) {
    if (seenIds.has(colModel)) continue;
    pushOption({
      id: colModel,
      label: formatArenaModelLabel(colModel),
      group: resolveModelGroupLabel(colModel),
      source: 'catalog',
      supportsThinking: getModelInfo(colModel)?.supportsThinking ?? false,
    });
  }

  return options;
}

/** 将模型目录按搜索词过滤并按提供商分组。 */
export function groupArenaCatalog(
  catalog: readonly ArenaModelOption[],
  query: string,
): GroupedArenaCatalogSection[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const sections: GroupedArenaCatalogSection[] = [];
  const indexByGroup = new Map<string, number>();

  for (const opt of catalog) {
    if (normalizedQuery) {
      const haystack = `${opt.label} ${opt.group} ${opt.id}`.toLocaleLowerCase();
      if (!haystack.includes(normalizedQuery)) continue;
    }
    const existingIndex = indexByGroup.get(opt.group);
    if (existingIndex === undefined) {
      indexByGroup.set(opt.group, sections.length);
      sections.push({ group: opt.group, options: [opt] });
    } else {
      sections[existingIndex]!.options.push(opt);
    }
  }

  return sections;
}

/** 为分栏预设切换器（2 栏 / 3 栏 / 4 网格）挑选尚未出现在当前列中的候选模型。 */
export function pickDistinctArenaOptions(
  catalog: readonly ArenaModelOption[],
  existingModelIds: readonly string[],
  neededCount: number,
): ArenaModelOption[] {
  if (neededCount <= 0 || catalog.length === 0) return [];
  const used = new Set(existingModelIds);
  const picked: ArenaModelOption[] = [];

  for (const opt of catalog) {
    if (picked.length >= neededCount) break;
    if (used.has(opt.id)) continue;
    used.add(opt.id);
    picked.push(opt);
  }

  // 当可用目录总数少于目标槽位时，循环补齐以确保布局切换总能精确落到目标列数
  let fallbackIndex = 0;
  while (picked.length < neededCount) {
    picked.push(catalog[fallbackIndex % catalog.length]!);
    fallbackIndex += 1;
  }

  return picked;
}

/** 将模型 ID 渲染为可读标题。 */
export function formatArenaModelLabel(modelId: string): string {
  const staticInfo = getModelInfo(modelId);
  if (staticInfo) return staticInfo.label;

  const custom = parseCustomModelId(modelId);
  if (custom) {
    const provider = useCustomProvidersStore
      .getState()
      .providers.find((p) => p?.id === custom.providerId);
    return provider ? `${provider.name} · ${custom.rawModelId}` : custom.rawModelId;
  }

  if (modelId.startsWith('ollama:')) return modelId.slice('ollama:'.length);
  if (modelId.startsWith('lmstudio:')) return modelId.slice('lmstudio:'.length);
  return modelId;
}

/** 根据模型 ID 推断简短 Provider 分组标签。 */
export function resolveModelGroupLabel(modelId: string): string {
  const staticInfo = getModelInfo(modelId);
  if (staticInfo) return staticInfo.groupLabel;

  if (modelId.startsWith('ollama:')) return 'Ollama 本地';
  if (modelId.startsWith('lmstudio:')) return 'LM Studio 本地';

  const custom = parseCustomModelId(modelId);
  if (custom) {
    const provider = useCustomProvidersStore
      .getState()
      .providers.find((p) => p?.id === custom.providerId);
    return provider?.name ?? '自定义';
  }
  return '自定义';
}

/** 判断指定模型是否支持深度思考。 */
export function resolveModelSupportsThinking(
  modelId: string,
  catalog: readonly ArenaModelOption[],
): boolean {
  const matched = catalog.find((opt) => opt.id === modelId);
  if (matched) return matched.supportsThinking;
  return getModelInfo(modelId)?.supportsThinking ?? false;
}

/** 根据模型与分组标签生成极简提供商字母徽标（Monogram）。 */
export function resolveProviderMonogram(
  modelId: string,
  groupLabel?: string,
): ProviderMonogram {
  const group = (groupLabel ?? resolveModelGroupLabel(modelId)).toLocaleLowerCase();
  const id = modelId.toLocaleLowerCase();

  if (group.includes('anthropic') || id.startsWith('claude')) {
    return {
      code: 'A',
      toneClass:
        'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300',
    };
  }
  if (group.includes('openai') || id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) {
    return {
      code: 'O',
      toneClass:
        'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300',
    };
  }
  if (group.includes('deepseek') || id.includes('deepseek')) {
    return {
      code: 'D',
      toneClass:
        'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-500/15 dark:text-sky-300',
    };
  }
  if (group.includes('minimax') || id.includes('minimax')) {
    return {
      code: 'M',
      toneClass:
        'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:border-violet-400/30 dark:bg-violet-500/15 dark:text-violet-300',
    };
  }
  if (group.includes('ollama') || id.startsWith('ollama:')) {
    return {
      code: 'OL',
      toneClass:
        'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/35 dark:bg-emerald-500/18 dark:text-emerald-300',
    };
  }
  if (group.includes('lm studio') || id.startsWith('lmstudio:')) {
    return {
      code: 'LM',
      toneClass:
        'border-cyan-500/35 bg-cyan-500/12 text-cyan-700 dark:border-cyan-400/35 dark:bg-cyan-500/18 dark:text-cyan-300',
    };
  }

  const rawGroup = (groupLabel ?? resolveModelGroupLabel(modelId)).trim();
  const asciiChars = rawGroup.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const code = asciiChars.slice(0, 2) || rawGroup.slice(0, 1) || 'AI';

  return {
    code,
    toneClass: 'border-border bg-surface-subtle text-foreground/80',
  };
}

/**
 * 选中本机 Ollama / LM Studio 模型时，尽量自动绑定为自定义 OpenAI 兼容 Provider，
 * 以便 `useArenaStore.runAll` 可直接发起流式请求；若当前环境未接通持久化则安全回退。
 */
export async function ensureArenaOptionModelId(option: ArenaModelOption): Promise<string> {
  if (!option.localDiscovery) return option.id;

  const { runtime, baseUrl, rawModelName, allModels } = option.localDiscovery;
  const store = useCustomProvidersStore.getState();
  const normalizedUrl = normalizeBaseUrl(baseUrl);
  const existing = store.providers
    .filter(Boolean)
    .find((p) => normalizeBaseUrl(p.baseUrl) === normalizedUrl);

  try {
    if (existing) {
      const mergedModels = existing.modelIds.includes(rawModelName)
        ? existing.modelIds
        : [...existing.modelIds, rawModelName];
      if (!existing.enabled || mergedModels.length !== existing.modelIds.length) {
        await store.updateProvider(existing.id, {
          enabled: true,
          modelIds: mergedModels,
        });
      }
      return makeCustomModelId(existing.id, rawModelName);
    }

    const created = await store.createProvider({
      name: runtime === 'ollama' ? 'Ollama Local' : 'LM Studio Local',
      protocol: 'openai-compatible',
      baseUrl,
      modelIds: allModels.includes(rawModelName) ? allModels : [rawModelName, ...allModels],
      selectedModelId: rawModelName,
      supportsThinking: false,
      supportsTools: true,
      streamMode: 'stream',
    });
    if (!created?.id) {
      useCustomProvidersStore.setState((state) => ({
        providers: state.providers.filter(Boolean),
      }));
      return option.id;
    }
    await setApiKey(created.id, 'local-runtime').catch(() => undefined);
    return makeCustomModelId(created.id, rawModelName);
  } catch {
    useCustomProvidersStore.setState((state) => ({
      providers: state.providers.filter(Boolean),
    }));
    return option.id;
  }
}

/** 计算多列对比完成后的“最快”和“最省”列 ID（至少 2 列完成时才突出标注）。 */
export function computeArenaHighlights(columns: readonly ArenaColumnState[]): {
  fastestId: string | null;
  cheapestId: string | null;
} {
  const finished = columns.filter((c) => c.status === 'done');
  if (finished.length < 2) {
    return { fastestId: null, cheapestId: null };
  }

  let fastestId: string | null = null;
  let minDuration = Number.POSITIVE_INFINITY;
  for (const col of finished) {
    if (col.durationMs !== null && col.durationMs < minDuration) {
      minDuration = col.durationMs;
      fastestId = col.id;
    }
  }

  let cheapestId: string | null = null;
  let minCost = Number.POSITIVE_INFINITY;
  for (const col of finished) {
    if (col.estimatedCostUsd !== null && col.estimatedCostUsd > 0 && col.estimatedCostUsd < minCost) {
      minCost = col.estimatedCostUsd;
      cheapestId = col.id;
    }
  }

  return { fastestId, cheapestId };
}

/** 按列数返回无边距分屏网格类名（4 列采用 2×2 田字格分屏）。 */
export function getArenaGridClass(columnCount: number): string {
  if (columnCount <= 2) return 'grid-cols-1 md:grid-cols-2';
  if (columnCount === 3) return 'grid-cols-1 lg:grid-cols-3';
  return 'grid-cols-1 md:grid-cols-2 md:grid-rows-2';
}

/** 为无边距分屏面板计算精确的 1px 内部分割线，避免外框重线。 */
export function getArenaPaneBorderClass(index: number, columnCount: number): string {
  if (columnCount <= 2) {
    return index === 0 ? 'border-b border-border/60 md:border-r md:border-b-0' : '';
  }
  if (columnCount === 3) {
    return index < 2 ? 'border-b border-border/60 lg:border-r lg:border-b-0' : '';
  }
  // 4 列 2×2 Quad Split Grid
  if (index === 0) return 'border-b border-border/60 md:border-r';
  if (index === 1) return 'border-b border-border/60';
  if (index === 2) return 'border-b border-border/60 md:border-r md:border-b-0';
  return '';
}

/** 格式化 Token 数为紧凑文本。 */
export function formatTokenCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 10_000) return `${(count / 1000).toFixed(1)}k`;
  return count.toLocaleString('en-US');
}
