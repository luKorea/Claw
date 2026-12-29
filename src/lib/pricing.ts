/**
 * 模型 Token 定价表与成本估算 (Claw 2.0)
 *
 * 价格单位：USD / 1,000,000 tokens (per 1M tokens)。
 * 用于单条消息估算、Arena 多模型对比及 UsageAnalytics 成本聚合。
 */

import { parseCustomModelId } from '@/types/providers';
import type { Usage } from '@/types/claude';
import type { UsageAnalytics } from '@/types/workstation';

export interface ModelPricing {
  /** 输入 token 单价 (USD / 1M) */
  inputPerMillion: number;
  /** 输出 token 单价 (USD / 1M，含 reasoning) */
  outputPerMillion: number;
  /** 缓存命中读取单价 (USD / 1M) */
  cacheReadPerMillion: number;
  /** 缓存写入单价 (USD / 1M，默认 1.25x inputPerMillion) */
  cacheWritePerMillion?: number;
  /** 价格参考说明 */
  label: string;
}

const ZERO_PRICING: ModelPricing = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  cacheReadPerMillion: 0,
  cacheWritePerMillion: 0,
  label: 'Local / Free',
};

const LOCAL_MODEL_RE = /(?:^|\/)(?:local[-_:]|ollama[-_:/]|lmstudio[-_:/])|local-ollama/i;

export const MODEL_PRICING_TABLE: Record<string, ModelPricing> = {
  // Anthropic
  'claude-opus-4-6': {
    inputPerMillion: 15,
    outputPerMillion: 75,
    cacheReadPerMillion: 1.5,
    cacheWritePerMillion: 18.75,
    label: 'Claude Opus 4.6',
  },
  'claude-sonnet-4-6': {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    cacheWritePerMillion: 3.75,
    label: 'Claude Sonnet 4.6',
  },
  'claude-haiku-4-5-20251001': {
    inputPerMillion: 0.8,
    outputPerMillion: 4,
    cacheReadPerMillion: 0.08,
    cacheWritePerMillion: 1.0,
    label: 'Claude Haiku 4.5',
  },
  // OpenAI
  'gpt-5': {
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.25,
    label: 'GPT-5',
  },
  'gpt-5-mini': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.04,
    label: 'GPT-5 mini',
  },
  'gpt-5-nano': {
    inputPerMillion: 0.1,
    outputPerMillion: 0.4,
    cacheReadPerMillion: 0.01,
    label: 'GPT-5 nano',
  },
  'gpt-4.1': {
    inputPerMillion: 2.0,
    outputPerMillion: 8.0,
    cacheReadPerMillion: 0.5,
    label: 'GPT-4.1',
  },
  'gpt-4.1-mini': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.1,
    label: 'GPT-4.1 mini',
  },
  'gpt-4.1-nano': {
    inputPerMillion: 0.1,
    outputPerMillion: 0.4,
    cacheReadPerMillion: 0.025,
    label: 'GPT-4.1 nano',
  },
  'gpt-4o': {
    inputPerMillion: 2.5,
    outputPerMillion: 10,
    cacheReadPerMillion: 1.25,
    label: 'GPT-4o',
  },
  'gpt-4o-mini': {
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.075,
    label: 'GPT-4o mini',
  },
  o1: {
    inputPerMillion: 15,
    outputPerMillion: 60,
    cacheReadPerMillion: 7.5,
    label: 'OpenAI o1',
  },
  o3: {
    inputPerMillion: 2.0,
    outputPerMillion: 8.0,
    cacheReadPerMillion: 0.5,
    label: 'OpenAI o3',
  },
  'o3-mini': {
    inputPerMillion: 1.1,
    outputPerMillion: 4.4,
    cacheReadPerMillion: 0.55,
    label: 'OpenAI o3-mini',
  },
  'o4-mini': {
    inputPerMillion: 1.1,
    outputPerMillion: 4.4,
    cacheReadPerMillion: 0.275,
    label: 'OpenAI o4-mini',
  },
  // Google Gemini
  'gemini-2.5-pro': {
    inputPerMillion: 1.25,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.31,
    label: 'Gemini 2.5 Pro',
  },
  'gemini-2.5-flash': {
    inputPerMillion: 0.15,
    outputPerMillion: 0.6,
    cacheReadPerMillion: 0.0375,
    label: 'Gemini 2.5 Flash',
  },
  'gemini-3-pro': {
    inputPerMillion: 2.0,
    outputPerMillion: 12,
    cacheReadPerMillion: 0.5,
    label: 'Gemini 3 Pro',
  },
  'gemini-3-flash': {
    inputPerMillion: 0.25,
    outputPerMillion: 1.5,
    cacheReadPerMillion: 0.06,
    label: 'Gemini 3 Flash',
  },
  // DeepSeek
  'deepseek-chat': {
    inputPerMillion: 0.27,
    outputPerMillion: 1.1,
    cacheReadPerMillion: 0.07,
    label: 'DeepSeek-V3',
  },
  'deepseek-reasoner': {
    inputPerMillion: 0.55,
    outputPerMillion: 2.19,
    cacheReadPerMillion: 0.14,
    label: 'DeepSeek-R1',
  },
  'deepseek-v4-pro': {
    inputPerMillion: 0.55,
    outputPerMillion: 2.19,
    cacheReadPerMillion: 0.14,
    label: 'DeepSeek-V4 Pro',
  },
  'deepseek-v4-flash': {
    inputPerMillion: 0.2,
    outputPerMillion: 0.8,
    cacheReadPerMillion: 0.05,
    label: 'DeepSeek-V4 Flash',
  },
  // Qwen
  'qwen-max': {
    inputPerMillion: 1.6,
    outputPerMillion: 6.4,
    cacheReadPerMillion: 0.4,
    label: 'Qwen Max',
  },
  'qwen-plus': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.2,
    cacheReadPerMillion: 0.1,
    label: 'Qwen Plus',
  },
  'qwen-flash': {
    inputPerMillion: 0.1,
    outputPerMillion: 0.4,
    cacheReadPerMillion: 0.025,
    label: 'Qwen Flash',
  },
  // GLM
  'glm-5': {
    inputPerMillion: 0.8,
    outputPerMillion: 3.2,
    cacheReadPerMillion: 0.2,
    label: 'GLM-5',
  },
  'glm-4.5': {
    inputPerMillion: 0.5,
    outputPerMillion: 2.0,
    cacheReadPerMillion: 0.125,
    label: 'GLM-4.5',
  },
  // Kimi / Moonshot
  'kimi-k3': {
    inputPerMillion: 0.8,
    outputPerMillion: 3.2,
    cacheReadPerMillion: 0.2,
    label: 'Kimi K3',
  },
  'kimi-k2': {
    inputPerMillion: 0.6,
    outputPerMillion: 2.5,
    cacheReadPerMillion: 0.15,
    label: 'Kimi K2',
  },
  // Doubao
  'doubao-seed': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.1,
    label: 'Doubao Seed',
  },
  // MiniMax
  'MiniMax-M4': {
    inputPerMillion: 1.2,
    outputPerMillion: 4.8,
    cacheReadPerMillion: 0.12,
    label: 'MiniMax M4',
  },
  'MiniMax-M3': {
    inputPerMillion: 1.2,
    outputPerMillion: 4.8,
    cacheReadPerMillion: 0.12,
    label: 'MiniMax M3',
  },
  'MiniMax-M2.7': {
    inputPerMillion: 0.8,
    outputPerMillion: 3.2,
    cacheReadPerMillion: 0.08,
    label: 'MiniMax M2.7',
  },
  'MiniMax-M2.7-highspeed': {
    inputPerMillion: 0.6,
    outputPerMillion: 2.4,
    cacheReadPerMillion: 0.06,
    label: 'MiniMax M2.7 Highspeed',
  },
  'MiniMax-M2.5': {
    inputPerMillion: 0.5,
    outputPerMillion: 2.0,
    cacheReadPerMillion: 0.05,
    label: 'MiniMax M2.5',
  },
  'MiniMax-M2.5-highspeed': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.04,
    label: 'MiniMax M2.5 Highspeed',
  },
  'MiniMax-M2.1': {
    inputPerMillion: 0.4,
    outputPerMillion: 1.6,
    cacheReadPerMillion: 0.04,
    label: 'MiniMax M2.1',
  },
  'MiniMax-M2.1-highspeed': {
    inputPerMillion: 0.3,
    outputPerMillion: 1.2,
    cacheReadPerMillion: 0.03,
    label: 'MiniMax M2.1 Highspeed',
  },
  'MiniMax-M2': {
    inputPerMillion: 0.3,
    outputPerMillion: 1.2,
    cacheReadPerMillion: 0.03,
    label: 'MiniMax M2',
  },
};

/** 查找指定模型 ID 的单价（支持 custom-model:* 拆解与系列前缀回退；本地模型返回 0）。 */
export function getModelPricing(modelId: string): ModelPricing {
  const parsed = parseCustomModelId(modelId);
  const raw = (parsed ? parsed.rawModelId : modelId).trim();
  if (!raw || LOCAL_MODEL_RE.test(raw)) return ZERO_PRICING;

  const exact = MODEL_PRICING_TABLE[raw];
  if (exact) return exact;

  const lower = raw.toLowerCase();
  if (lower.includes('claude-opus')) return MODEL_PRICING_TABLE['claude-opus-4-6']!;
  if (lower.includes('claude-sonnet')) return MODEL_PRICING_TABLE['claude-sonnet-4-6']!;
  if (lower.includes('claude-haiku')) return MODEL_PRICING_TABLE['claude-haiku-4-5-20251001']!;
  if (lower.includes('gpt-5-nano')) return MODEL_PRICING_TABLE['gpt-5-nano']!;
  if (lower.includes('gpt-5-mini')) return MODEL_PRICING_TABLE['gpt-5-mini']!;
  if (lower.includes('gpt-5')) return MODEL_PRICING_TABLE['gpt-5']!;
  if (lower.includes('gpt-4.1-nano')) return MODEL_PRICING_TABLE['gpt-4.1-nano']!;
  if (lower.includes('gpt-4.1-mini')) return MODEL_PRICING_TABLE['gpt-4.1-mini']!;
  if (lower.includes('gpt-4.1')) return MODEL_PRICING_TABLE['gpt-4.1']!;
  if (lower.includes('gpt-4o-mini')) return MODEL_PRICING_TABLE['gpt-4o-mini']!;
  if (lower.includes('gpt-4o')) return MODEL_PRICING_TABLE['gpt-4o']!;
  if (/(?:^|\/)o4-mini/.test(lower)) return MODEL_PRICING_TABLE['o4-mini']!;
  if (/(?:^|\/)o3-mini/.test(lower)) return MODEL_PRICING_TABLE['o3-mini']!;
  if (/(?:^|\/)o3(?:[-_.]|$)/.test(lower)) return MODEL_PRICING_TABLE['o3']!;
  if (/(?:^|\/)o1(?:[-_.]|$)/.test(lower)) return MODEL_PRICING_TABLE['o1']!;
  if (lower.includes('gemini-3') && lower.includes('flash')) return MODEL_PRICING_TABLE['gemini-3-flash']!;
  if (lower.includes('gemini-3')) return MODEL_PRICING_TABLE['gemini-3-pro']!;
  if (lower.includes('gemini') && (lower.includes('flash') || lower.includes('lite'))) {
    return MODEL_PRICING_TABLE['gemini-2.5-flash']!;
  }
  if (lower.includes('gemini')) return MODEL_PRICING_TABLE['gemini-2.5-pro']!;
  if (lower.includes('deepseek-v4-flash') || lower.includes('deepseek-flash')) {
    return MODEL_PRICING_TABLE['deepseek-v4-flash']!;
  }
  if (
    lower.includes('deepseek-reasoner') ||
    lower.includes('deepseek-r1') ||
    lower.includes('deepseek-v4')
  ) {
    return MODEL_PRICING_TABLE['deepseek-reasoner']!;
  }
  if (lower.includes('deepseek')) return MODEL_PRICING_TABLE['deepseek-chat']!;
  if (lower.includes('qwen') || lower.includes('qwq')) {
    if (lower.includes('max')) return MODEL_PRICING_TABLE['qwen-max']!;
    if (lower.includes('flash') || lower.includes('turbo') || lower.includes('lite')) {
      return MODEL_PRICING_TABLE['qwen-flash']!;
    }
    return MODEL_PRICING_TABLE['qwen-plus']!;
  }
  if (lower.includes('glm-5')) return MODEL_PRICING_TABLE['glm-5']!;
  if (lower.includes('glm')) return MODEL_PRICING_TABLE['glm-4.5']!;
  if (lower.includes('kimi-k3')) return MODEL_PRICING_TABLE['kimi-k3']!;
  if (lower.includes('kimi') || lower.includes('moonshot')) return MODEL_PRICING_TABLE['kimi-k2']!;
  if (lower.includes('doubao')) return MODEL_PRICING_TABLE['doubao-seed']!;
  if (lower.includes('minimax-m4')) return MODEL_PRICING_TABLE['MiniMax-M4']!;
  if (lower.includes('minimax-m3')) return MODEL_PRICING_TABLE['MiniMax-M3']!;
  if (lower.includes('minimax-m2.5')) return MODEL_PRICING_TABLE['MiniMax-M2.5']!;
  if (lower.includes('minimax')) return MODEL_PRICING_TABLE['MiniMax-M2.7']!;

  return ZERO_PRICING;
}

export interface TokenUsageCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

/** 按 Token 用量计算美元成本（计入 cacheRead 与 cacheCreation 写入费率，不出现负数）。 */
export function calculateUsageCostUsd(modelId: string, counts: TokenUsageCounts): number {
  const pricing = getModelPricing(modelId);
  const cacheRead = Math.max(0, counts.cacheReadTokens ?? 0);
  const cacheCreation = Math.max(0, counts.cacheCreationTokens ?? 0);
  const billableInput = Math.max(0, counts.inputTokens - cacheRead);
  const output = Math.max(0, counts.outputTokens);
  const cacheWriteRate = pricing.cacheWritePerMillion ?? pricing.inputPerMillion * 1.25;

  const cost =
    (billableInput / 1_000_000) * pricing.inputPerMillion +
    (cacheRead / 1_000_000) * pricing.cacheReadPerMillion +
    (cacheCreation / 1_000_000) * cacheWriteRate +
    (output / 1_000_000) * pricing.outputPerMillion;

  return Number(cost.toFixed(6));
}

/** 从归一化 `Usage` 对象直接计算美元成本。 */
export function calculateMessageUsageCostUsd(modelId: string, usage: Usage | null | undefined): number {
  if (!usage) return 0;
  return calculateUsageCostUsd(modelId, {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
  });
}

/** 聚合 `UsageAnalytics` 全部模型的总成本（USD）。 */
export function calculateAnalyticsTotalCostUsd(analytics: UsageAnalytics): number {
  const total = analytics.byModel.reduce(
    (sum, item) =>
      sum +
      calculateUsageCostUsd(item.model, {
        inputTokens: item.inputTokens,
        outputTokens: item.outputTokens,
        cacheReadTokens: item.cacheReadTokens,
      }),
    0,
  );
  return Number(total.toFixed(6));
}

/** 格式化美元金额为易读展示文本。 */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.001) return `<$0.001`;
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
