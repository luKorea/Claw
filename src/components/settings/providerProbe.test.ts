import { describe, expect, it } from 'vitest';

import {
  defaultFallbackModelForProtocol,
  isDefaultPlaceholderModelList,
  isModelUnavailableError,
  isNonChatModelId,
  pickBestProbeModels,
  selectAutoSyncModels,
} from '@/components/settings/providerProbe';

describe('providerProbe', () => {
  it('准确区分对话模型与非对话模型（生图/生视频/向量/语音）', () => {
    expect(isNonChatModelId('qwen-image-2.0')).toBe(true);
    expect(isNonChatModelId('gpt-image-1')).toBe(true);
    expect(isNonChatModelId('wan3.0-video')).toBe(true);
    expect(isNonChatModelId('MiniMax-Hailuo-02')).toBe(true);
    expect(isNonChatModelId('text-embedding-3-small')).toBe(true);
    expect(isNonChatModelId('bge-reranker-v2-m3')).toBe(true);
    expect(isNonChatModelId('whisper-1')).toBe(true);
    expect(isNonChatModelId('tts-1-hd')).toBe(true);
    expect(isNonChatModelId('sora-2')).toBe(true);
    expect(isNonChatModelId('wan2.6-t2v')).toBe(true);

    expect(isNonChatModelId('qwen3.8-flash')).toBe(false);
    expect(isNonChatModelId('deepseek-v4-flash')).toBe(false);
    expect(isNonChatModelId('kimi-k2.5')).toBe(false);
    expect(isNonChatModelId('claude-sonnet-4-6')).toBe(false);
    expect(isNonChatModelId('gpt-4o-mini')).toBe(false);
    expect(isNonChatModelId('qwen-vl-max')).toBe(false);
  });

  it('准确识别 NewAPI / OpenAI / Anthropic 的模型不可用错误并排除鉴权错误', () => {
    expect(
      isModelUnavailableError(
        new Error(
          'Custom provider chat HTTP 503 (https://llm.quwork.cn/v1/messages): {"error":{"code":"model_not_found","message":"分组 下模型 gpt-4o 无可用渠道（distributor）","type":"new_api_error"}}',
        ),
      ),
    ).toBe(true);

    expect(
      isModelUnavailableError(
        new Error('The model `gpt-4o` does not exist or you do not have access to it.'),
      ),
    ).toBe(true);

    expect(
      isModelUnavailableError(
        new Error('Custom provider chat HTTP 401: invalid_api_key 鉴权失败'),
      ),
    ).toBe(false);

    expect(
      isModelUnavailableError(new Error('HTTP 403 insufficient_quota 余额不足')),
    ).toBe(false);
  });

  it('按协议优先级从混合模型目录中挑出最合适的聊天探针模型', () => {
    const relayModels = [
      'wan3.0-video',
      'qwen-image-2.0',
      'text-embedding-3-large',
      'kimi-k2.5',
      'deepseek-v4-flash',
      'qwen3.8-flash',
    ];

    const anthropicProbes = pickBestProbeModels(relayModels, 'anthropic-compatible', 3);
    expect(anthropicProbes).toEqual(['qwen3.8-flash', 'deepseek-v4-flash', 'kimi-k2.5']);

    const withClaude = [...relayModels, 'claude-haiku-4-5', 'claude-opus-4-6'];
    expect(pickBestProbeModels(withClaude, 'anthropic-compatible', 2)[0]).toBe(
      'claude-haiku-4-5',
    );
  });

  it('识别默认占位列表并按协议提供兜底模型', () => {
    expect(isDefaultPlaceholderModelList(['gpt-4o'])).toBe(true);
    expect(isDefaultPlaceholderModelList(['claude-sonnet-4-6'])).toBe(true);
    expect(isDefaultPlaceholderModelList(['gpt-4o', 'claude-sonnet-4-6'])).toBe(true);
    expect(isDefaultPlaceholderModelList(['qwen3.8-flash'])).toBe(false);
    expect(defaultFallbackModelForProtocol('anthropic-compatible')).toBe('claude-sonnet-4-6');
    expect(defaultFallbackModelForProtocol('openai-compatible')).toBe('gpt-4o');
  });

  it('selectAutoSyncModels 对中小型目录保留全部，对超大目录按上限截断', () => {
    const small = ['qwen3.8-flash', 'qwen-image-2.0', 'wan3.0-video'];
    expect(selectAutoSyncModels(small, 'openai-compatible', 30)).toEqual(small);

    const huge = Array.from({ length: 45 }, (_, i) => `model-${i}`);
    expect(selectAutoSyncModels(huge, 'openai-compatible', 20)).toHaveLength(20);
  });
});
