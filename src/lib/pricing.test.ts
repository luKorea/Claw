import { describe, expect, it } from 'vitest';

import {
  calculateAnalyticsTotalCostUsd,
  calculateMessageUsageCostUsd,
  calculateUsageCostUsd,
  formatUsd,
  getModelPricing,
} from '@/lib/pricing';
import { makeCustomModelId } from '@/types/providers';
import type { UsageAnalytics } from '@/types/workstation';

describe('lib/pricing', () => {
  it('按精确模型 ID 返回定价', () => {
    const sonnet = getModelPricing('claude-sonnet-4-6');
    expect(sonnet.inputPerMillion).toBe(3);
    expect(sonnet.outputPerMillion).toBe(15);
    expect(sonnet.cacheReadPerMillion).toBe(0.3);
  });

  it('支持 custom-model:* 拆解与系列前缀回退', () => {
    const customSonnet = makeCustomModelId('custom:proxy', 'claude-sonnet-4-6-20260101');
    expect(getModelPricing(customSonnet).inputPerMillion).toBe(3);
    expect(getModelPricing('deepseek-r1-distill').outputPerMillion).toBe(2.19);
    expect(getModelPricing('local-ollama-qwen2.5').inputPerMillion).toBe(0);
  });

  it('calculateUsageCostUsd 正确扣除 cacheRead 输入并计算总价', () => {
    // claude-sonnet-4-6: input $3/M, cacheRead $0.3/M, output $15/M
    // 1,000,000 input (含 500,000 cacheRead) + 200,000 output
    // = 0.5*3 + 0.5*0.3 + 0.2*15 = 1.5 + 0.15 + 3.0 = 4.65
    const cost = calculateUsageCostUsd('claude-sonnet-4-6', {
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      cacheReadTokens: 500_000,
    });
    expect(cost).toBeCloseTo(4.65, 5);
  });

  it('calculateMessageUsageCostUsd 支持空 usage 归零', () => {
    expect(calculateMessageUsageCostUsd('gpt-5', null)).toBe(0);
    expect(
      calculateMessageUsageCostUsd('gpt-5', {
        input_tokens: 100_000,
        output_tokens: 50_000,
      }),
    ).toBeCloseTo(0.75, 5);
  });

  it('calculateAnalyticsTotalCostUsd 聚合全部模型成本', () => {
    const analytics: UsageAnalytics = {
      totalInputTokens: 2_000_000,
      totalOutputTokens: 400_000,
      totalReasoningTokens: 0,
      totalCacheReadTokens: 0,
      totalRequests: 20,
      byDay: [],
      byModel: [
        {
          model: 'gpt-5',
          inputTokens: 1_000_000,
          outputTokens: 200_000,
          cacheReadTokens: 0,
          requests: 10,
        },
        {
          model: 'claude-sonnet-4-6',
          inputTokens: 1_000_000,
          outputTokens: 200_000,
          cacheReadTokens: 0,
          requests: 10,
        },
      ],
    };
    // gpt-5: 2.5 + 2.0 = 4.5; sonnet: 3.0 + 3.0 = 6.0 => 10.5
    expect(calculateAnalyticsTotalCostUsd(analytics)).toBeCloseTo(10.5, 5);
  });

  it('formatUsd 覆盖零值、极小值与常规金额', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.0002)).toBe('<$0.001');
    expect(formatUsd(0.0045)).toBe('$0.0045');
    expect(formatUsd(0.125)).toBe('$0.125');
    expect(formatUsd(12.345)).toBe('$12.35');
  });
});
