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
  /** 价格参考说明 */
  label: string;
}

const ZERO_PRICING: ModelPricing = {
  inputPerMillion: 0,
  outputPerMillion: 0,
  cacheReadPerMillion: 0,
  label: 'Local / Free',
};

export const MODEL_PRICING_TABLE: Record<string, ModelPricing> = {
  // Anthropic
  'claude-opus-4-8': {
    inputPerMillion: 15,
    outputPerMillion: 75,
    cacheReadPerMillion: 1.5,
    label: 'Claude Opus 4.8',
  },
  'claude-sonnet-4-6': {
    inputPerMillion: 3,
    outputPerMillion: 15,
    cacheReadPerMillion: 0.3,
    label: 'Claude Sonnet 4.6',
  },
  'claude-haiku-4-5-20251001': {
    inputPerMillion: 0.8,
    outputPerMillion: 4,
    cacheReadPerMillion: 0.08,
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
  // MiniMax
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

/** 查找指定模型 ID 的单价（支持 custom-model:* 拆解与系列前缀回退）。 */
export function getModelPricing(modelId: string): ModelPricing {
  const parsed = parseCustomModelId(modelId);
  const raw = parsed ? parsed.rawModelId : modelId;

  const exact = MODEL_PRICING_TABLE[raw];
  if (exact) return exact;

  const lower = raw.toLowerCase();
  if (lower.includes('claude-opus')) return MODEL_PRICING_TABLE['claude-opus-4-8']!;
  if (lower.includes('claude-sonnet')) return MODEL_PRICING_TABLE['claude-sonnet-4-6']!;
  if (lower.includes('claude-haiku')) return MODEL_PRICING_TABLE['claude-haiku-4-5-20251001']!;
  if (lower.includes('gpt-5-mini')) return MODEL_PRICING_TABLE['gpt-5-mini']!;
  if (lower.includes('gpt-5')) return MODEL_PRICING_TABLE['gpt-5']!;
  if (lower.includes('gpt-4o-mini')) return MODEL_PRICING_TABLE['gpt-4o-mini']!;
  if (lower.includes('gpt-4o')) return MODEL_PRICING_TABLE['gpt-4o']!;
  if (lower.includes('deepseek-reasoner') || lower.includes('deepseek-r1')) {
    return MODEL_PRICING_TABLE['deepseek-reasoner']!;
  }
  if (lower.includes('deepseek')) return MODEL_PRICING_TABLE['deepseek-chat']!;
  if (lower.includes('minimax-m3')) return MODEL_PRICING_TABLE['MiniMax-M3']!;
  if (lower.includes('minimax')) return MODEL_PRICING_TABLE['MiniMax-M2.7']!;

  return ZERO_PRICING;
}

export interface TokenUsageCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}

/** 按 Token 用量计算美元成本（扣除已计入 cacheRead 的重复输入部分，不出现负数）。 */
export function calculateUsageCostUsd(modelId: string, counts: TokenUsageCounts): number {
  const pricing = getModelPricing(modelId);
  const cacheRead = Math.max(0, counts.cacheReadTokens ?? 0);
  const billableInput = Math.max(0, counts.inputTokens - cacheRead);
  const output = Math.max(0, counts.outputTokens);

  const cost =
    (billableInput / 1_000_000) * pricing.inputPerMillion +
    (cacheRead / 1_000_000) * pricing.cacheReadPerMillion +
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
