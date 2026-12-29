import { inferModelModality } from '@/components/settings/providerCatalog';
import type { CustomProviderProtocol } from '@/stores/customProviders';

const NON_CHAT_MODEL_RE =
  /(^|[-_/.])(image|img|dall-e|flux|midjourney|mj|ideogram|recraft|seedream|kolors|sdxl|sd3|stable-diffusion|imagen|video|sora|veo|kling|hailuo|runway|luma|pika|seedance|vidu|cogvideo|happywan|happyhorse|minimax-h\d+|wanx|tts|whisper|speech|audio|music|suno|udio|embed|embedding|embeddings|bge|e5|rerank|reranker|moderation|realtime|transcribe|transcription|ocr)([-_/.0-9]|$)/i;

const AUTH_OR_QUOTA_ERROR_RE =
  /\b(401|403|unauthorized|invalid_api_key|authentication_error|permission_error|insufficient_quota|quota_exceeded)\b|鉴权失败|密钥无效|余额不足|额度不足/i;

const MODEL_UNAVAILABLE_ERROR_RE =
  /\b(model_not_found|not_found_error|invalid_model|unsupported_model|unknown_model|channel_not_found)\b|无可用渠道|no available channel|model\b[^.\n]{0,40}\b(?:not found|does not exist|unavailable|not supported)|模型[^，。\n]{0,30}(?:不存在|不可用|无可用|未找到)/i;

const DEFAULT_PLACEHOLDER_MODELS = new Set(['gpt-4o', 'claude-sonnet-4-6']);

/**
 * 判断模型 ID 是否属于非对话类模型（生图、生视频、音频、向量、重排、审核等），
 * 用于连通性探测时避免向非聊天模型发送 chat 请求。
 */
export function isNonChatModelId(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  if (!lower) return true;
  if (inferModelModality(lower) !== 'chat') return true;
  if (lower.startsWith('text-embedding') || lower.includes('embedding')) return true;
  if (lower.includes('-t2v') || lower.includes('-i2v') || lower.includes('-t2i') || lower.includes('-i2i')) {
    return true;
  }
  return NON_CHAT_MODEL_RE.test(lower);
}

/**
 * 判断连通性检测失败是否源于目标模型不可用 / 无可用渠道，
 * 而非鉴权或网络故障；命中时可安全触发远程模型目录自动探测与自愈。
 */
export function isModelUnavailableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!message.trim()) return false;
  if (AUTH_OR_QUOTA_ERROR_RE.test(message)) return false;
  return MODEL_UNAVAILABLE_ERROR_RE.test(message);
}

/**
 * 判断当前模型列表是否仅为新建自定义服务商时自动填充的占位模型。
 */
export function isDefaultPlaceholderModelList(modelIds: readonly string[]): boolean {
  const normalized = Array.from(new Set(modelIds.map((id) => id.trim()).filter(Boolean)));
  if (normalized.length === 0) return true;
  if (normalized.length > DEFAULT_PLACEHOLDER_MODELS.size) return false;
  return normalized.every((id) => DEFAULT_PLACEHOLDER_MODELS.has(id));
}

function scoreChatCandidate(
  modelId: string,
  protocol: CustomProviderProtocol,
): number {
  const lower = modelId.toLowerCase();
  let score = 10;

  if (protocol === 'anthropic-compatible') {
    if (lower.includes('claude')) score += 100;
    else if (lower.includes('qwen')) score += 65;
    else if (lower.includes('deepseek')) score += 60;
    else if (lower.includes('kimi') || lower.includes('moonshot')) score += 55;
    else if (lower.includes('glm') || lower.includes('minimax')) score += 50;
    else if (lower.includes('gemini')) score += 45;
    else if (lower.includes('gpt')) score += 40;
  } else {
    if (lower.includes('gpt-4o-mini') || lower.includes('gpt-4.1-mini') || lower.includes('gpt-5-mini')) {
      score += 80;
    } else if (lower.includes('qwen')) {
      score += 75;
    } else if (lower.includes('deepseek')) {
      score += 70;
    } else if (lower.includes('gpt-4') || lower.includes('gpt-5')) {
      score += 65;
    } else if (lower.includes('kimi') || lower.includes('moonshot')) {
      score += 60;
    } else if (lower.includes('claude')) {
      score += 58;
    } else if (lower.includes('gemini')) {
      score += 52;
    } else if (lower.includes('glm') || lower.includes('minimax')) {
      score += 48;
    }
  }

  // 优先选择快速低延迟的轻量版本作为连通性探针
  if (/(flash|mini|haiku|turbo|lite|air)/i.test(lower)) score += 15;
  if (lower.includes('sonnet') || lower.includes('chat')) score += 8;
  if (lower.includes('opus')) score -= 6;
  if (lower.includes('preview') || lower.includes('exp')) score -= 3;
  // 偏向短而规范的模型名，避免长后缀快照排在最前
  score -= Math.min(10, Math.floor(lower.length / 16));

  return score;
}

/**
 * 从远程或本地模型列表中筛选并排序最适合做聊天连通性探测的候选模型。
 */
export function pickBestProbeModels(
  modelIds: readonly string[],
  protocol: CustomProviderProtocol,
  maxCount = 3,
): string[] {
  const unique = Array.from(new Set(modelIds.map((id) => id.trim()).filter(Boolean)));
  const chatModels = unique.filter((id) => !isNonChatModelId(id));
  chatModels.sort(
    (a, b) => scoreChatCandidate(b, protocol) - scoreChatCandidate(a, protocol),
  );
  return chatModels.slice(0, Math.max(1, maxCount));
}

/**
 * 从远程拉取的完整模型目录中挑选需要自动同步到服务商的初始模型集合：
 * 中小型中转站（<= maxCount）全部保留；超大聚合网关保留高优先级对话模型与部分多模态模型。
 */
export function selectAutoSyncModels(
  remoteModels: readonly string[],
  protocol: CustomProviderProtocol,
  maxCount = 30,
): string[] {
  const unique = Array.from(new Set(remoteModels.map((id) => id.trim()).filter(Boolean)));
  if (unique.length <= maxCount) return unique;

  const chat = pickBestProbeModels(unique, protocol, Math.max(1, maxCount - 6));
  const selected = new Set(chat);
  for (const id of unique) {
    if (selected.size >= maxCount) break;
    selected.add(id);
  }
  return Array.from(selected);
}

/**
 * 根据接口协议返回合理的兜底占位模型 ID（仅在未填写模型且无法拉取远程目录时使用）。
 */
export function defaultFallbackModelForProtocol(
  protocol: CustomProviderProtocol,
): string {
  return protocol === 'anthropic-compatible' ? 'claude-sonnet-4-6' : 'gpt-4o';
}
