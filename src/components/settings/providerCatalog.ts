import type {
  CustomProviderProtocol,
  CustomProviderStreamMode,
} from '@/stores/customProviders';
import {
  ALL_MODELS,
  PROVIDERS,
  type ModelInfo,
  type StaticProviderId,
} from '@/types/providers';
import type {
  LocalModelRuntime,
  SettingsSection,
  SettingsTab,
} from '@/types/workstation';

export interface BuiltinProviderVisualMeta {
  id: StaticProviderId;
  label: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  protocol: CustomProviderProtocol;
  defaultBaseUrl: string;
  docsUrl: string;
  docsLabel: string;
  keyPrefixHint: string;
  description: string;
}

export const BUILTIN_PROVIDER_META: Record<StaticProviderId, BuiltinProviderVisualMeta> = {
  anthropic: {
    id: 'anthropic',
    label: PROVIDERS.anthropic.label,
    monogram: 'A',
    accentBg: 'bg-[#D97757]/12 dark:bg-[#D97757]/20',
    accentText: 'text-[#C25E3D] dark:text-[#F09A7C]',
    accentBorder: 'border-[#D97757]/25',
    protocol: 'anthropic-compatible',
    defaultBaseUrl: 'https://api.anthropic.com',
    docsUrl: 'https://docs.anthropic.com',
    docsLabel: 'docs.anthropic.com',
    keyPrefixHint: 'sk-ant-',
    description: 'Claude 4 系列旗舰模型，支持原生 Extended Thinking 与多模态视觉。',
  },
  openai: {
    id: 'openai',
    label: PROVIDERS.openai.label,
    monogram: 'O',
    accentBg: 'bg-[#10A37F]/12 dark:bg-[#10A37F]/20',
    accentText: 'text-[#0D8A6B] dark:text-[#34D399]',
    accentBorder: 'border-[#10A37F]/25',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    docsUrl: 'https://platform.openai.com/docs',
    docsLabel: 'platform.openai.com',
    keyPrefixHint: 'sk-',
    description: 'GPT-5 与 GPT-4o 系列原生接口，支持动态模型目录拉取与工具调用。',
  },
  deepseek: {
    id: 'deepseek',
    label: PROVIDERS.deepseek.label,
    monogram: 'D',
    accentBg: 'bg-[#4D6BFE]/12 dark:bg-[#4D6BFE]/20',
    accentText: 'text-[#3B5BDB] dark:text-[#7C9BFF]',
    accentBorder: 'border-[#4D6BFE]/25',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com',
    docsUrl: 'https://api-docs.deepseek.com',
    docsLabel: 'api-docs.deepseek.com',
    keyPrefixHint: 'sk-',
    description: 'DeepSeek-V3 与 R1 深度推理接口，极高性价比，支持思考链路流式输出。',
  },
  minimaxi: {
    id: 'minimaxi',
    label: PROVIDERS.minimaxi.label,
    monogram: 'M',
    accentBg: 'bg-[#6366F1]/12 dark:bg-[#6366F1]/20',
    accentText: 'text-[#4F46E5] dark:text-[#A5B4FC]',
    accentBorder: 'border-[#6366F1]/25',
    protocol: 'anthropic-compatible',
    defaultBaseUrl: 'https://api.minimax.io/anthropic',
    docsUrl: 'https://platform.minimax.io/docs',
    docsLabel: 'platform.minimax.io',
    keyPrefixHint: 'sk-cp-',
    description: 'MiniMax M2.7 / M3 Anthropic 兼容高速桥接，支持思考与高并发响应。',
  },
};

export interface LocalRuntimeVisualMeta {
  runtime: LocalModelRuntime;
  label: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  defaultBaseUrl: string;
  docsUrl: string;
  description: string;
}

export const LOCAL_RUNTIME_META: Record<LocalModelRuntime, LocalRuntimeVisualMeta> = {
  ollama: {
    runtime: 'ollama',
    label: 'Ollama',
    monogram: 'OL',
    accentBg: 'bg-zinc-900/8 dark:bg-zinc-100/12',
    accentText: 'text-zinc-800 dark:text-zinc-200',
    accentBorder: 'border-zinc-500/25',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    docsUrl: 'https://ollama.com',
    description: '本机 11434 端口运行开源模型，零 API Key 离线隐私推理。',
  },
  lmstudio: {
    runtime: 'lmstudio',
    label: 'LM Studio',
    monogram: 'LM',
    accentBg: 'bg-violet-500/12 dark:bg-violet-500/20',
    accentText: 'text-violet-700 dark:text-violet-300',
    accentBorder: 'border-violet-500/25',
    defaultBaseUrl: 'http://127.0.0.1:1234/v1',
    docsUrl: 'https://lmstudio.ai',
    description: '本机 1234 端口 OpenAI 兼容推理服务，支持 GGUF / MLX 量化模型。',
  },
};

export interface QuickProviderPreset {
  id: string;
  name: string;
  subtitle: string;
  monogram: string;
  accentBg: string;
  accentText: string;
  protocol: CustomProviderProtocol;
  baseUrl: string;
  defaultModels: string[];
  supportsThinking: boolean;
  supportsTools: boolean;
}

export const QUICK_PROVIDER_PRESETS: readonly QuickProviderPreset[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    subtitle: '聚合全球 300+ 模型统一网关',
    monogram: 'OR',
    accentBg: 'bg-indigo-500/12 dark:bg-indigo-500/20',
    accentText: 'text-indigo-700 dark:text-indigo-300',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: [
      'anthropic/claude-sonnet-4',
      'openai/gpt-4o',
      'deepseek/deepseek-r1',
    ],
    supportsThinking: true,
    supportsTools: true,
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    subtitle: '满血 DeepSeek / Qwen 高速推理',
    monogram: 'SF',
    accentBg: 'bg-purple-500/12 dark:bg-purple-500/20',
    accentText: 'text-purple-700 dark:text-purple-300',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModels: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-72B-Instruct',
    ],
    supportsThinking: true,
    supportsTools: true,
  },
  {
    id: 'volcengine',
    name: '火山方舟 Volcengine',
    subtitle: '字节跳动豆包与满血 DeepSeek 接入点',
    monogram: 'VE',
    accentBg: 'bg-blue-500/12 dark:bg-blue-500/20',
    accentText: 'text-blue-700 dark:text-blue-300',
    protocol: 'openai-compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModels: ['doubao-1-5-pro-32k-250115', 'deepseek-r1-250120'],
    supportsThinking: true,
    supportsTools: true,
  },
  {
    id: 'dashscope',
    name: '阿里云百炼 DashScope',
    subtitle: '通义千问 Qwen / QwQ 官方兼容模式',
    monogram: 'DS',
    accentBg: 'bg-orange-500/12 dark:bg-orange-500/20',
    accentText: 'text-orange-700 dark:text-orange-300',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen-max', 'qwen-plus', 'qwq-32b'],
    supportsThinking: true,
    supportsTools: true,
  },
  {
    id: 'newapi',
    name: 'NewAPI / OneAPI 中转站',
    subtitle: '自建或团队 API 聚合中转网关',
    monogram: 'NA',
    accentBg: 'bg-teal-500/12 dark:bg-teal-500/20',
    accentText: 'text-teal-700 dark:text-teal-300',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.example.com/v1',
    defaultModels: ['gpt-4o', 'claude-sonnet-4-6'],
    supportsThinking: true,
    supportsTools: true,
  },
  {
    id: 'custom',
    name: '自定义服务商',
    subtitle: '自由填写 OpenAI 或 Anthropic 兼容端点',
    monogram: '+',
    accentBg: 'bg-muted',
    accentText: 'text-foreground',
    protocol: 'openai-compatible',
    baseUrl: '',
    defaultModels: [],
    supportsThinking: true,
    supportsTools: true,
  },
];

export const PROTOCOL_LABELS: Record<CustomProviderProtocol, string> = {
  'openai-compatible': 'OpenAI 兼容',
  'anthropic-compatible': 'Anthropic 兼容',
};

export const STREAM_MODE_LABELS: Record<CustomProviderStreamMode, string> = {
  auto: '自动',
  stream: '仅流式',
  'non-stream': '仅非流式',
};

const CUSTOM_PALETTES = [
  {
    bg: 'bg-sky-500/12 dark:bg-sky-500/20',
    text: 'text-sky-700 dark:text-sky-300',
    border: 'border-sky-500/25',
  },
  {
    bg: 'bg-emerald-500/12 dark:bg-emerald-500/20',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-500/25',
  },
  {
    bg: 'bg-amber-500/12 dark:bg-amber-500/20',
    text: 'text-amber-700 dark:text-amber-300',
    border: 'border-amber-500/25',
  },
  {
    bg: 'bg-violet-500/12 dark:bg-violet-500/20',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-500/25',
  },
  {
    bg: 'bg-rose-500/12 dark:bg-rose-500/20',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-500/25',
  },
  {
    bg: 'bg-cyan-500/12 dark:bg-cyan-500/20',
    text: 'text-cyan-700 dark:text-cyan-300',
    border: 'border-cyan-500/25',
  },
] as const;

export function getCustomProviderBadgeStyle(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return CUSTOM_PALETTES[hash % CUSTOM_PALETTES.length]!;
}

export function getProviderMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'AI';
  const ascii = trimmed.replace(/[^A-Za-z0-9]/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 2).toUpperCase();
  if (ascii.length === 1) return ascii.toUpperCase();
  return trimmed.slice(0, 1);
}

function hasEmptyUrlPath(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname.replace(/^\/+|\/+$/g, '').length === 0;
  } catch {
    return false;
  }
}

/**
 * 与 Rust `custom_provider.rs` 端点拼接规则完全一致的实时预览。
 */
export function buildEndpointPreview(
  rawBaseUrl: string,
  protocol: CustomProviderProtocol,
  builtinId?: StaticProviderId,
): string {
  const base = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!base) return '请输入有效的 API Base URL';

  if (protocol === 'anthropic-compatible') {
    const lower = base.toLowerCase();
    if (lower.endsWith('/messages')) return base;
    if (lower.endsWith('/models')) {
      return `${base.slice(0, -'/models'.length)}/messages`;
    }
    if (lower.endsWith('/v1')) return `${base}/messages`;
    return `${base}/v1/messages`;
  }

  // DeepSeek 原生适配器直连 `${base}/chat/completions`
  if (builtinId === 'deepseek' && base.toLowerCase() === 'https://api.deepseek.com') {
    return `${base}/chat/completions`;
  }

  const lower = base.toLowerCase();
  if (lower.endsWith('/chat/completions')) return base;
  if (lower.endsWith('/models')) {
    return `${base.slice(0, -'/models'.length)}/chat/completions`;
  }
  if (hasEmptyUrlPath(base)) {
    return `${base}/v1/chat/completions`;
  }
  return `${base}/chat/completions`;
}

export type ModelModality = 'chat' | 'image' | 'video' | 'embedding' | 'audio' | 'other';

const WAN_IMAGE_RE = /(^|[-_/.:])(wanx|wan[\w.-]*-(?:image|img|t2i|i2i))/i;

const VIDEO_MODALITY_RE =
  /(^|[-_/.:])(sora|veo|kling|hailuo|runway(?:ml)?|luma|pika|seedance|vidu[\w.-]*|cogvideo\w*|minimax-video|minimax-h\d+|happywan|happyhorse[\w.-]*|video|t2v|i2v|img2vid|image-to-video|text-to-video)([-_/.0-9:]|$)/i;
const WAN_VIDEO_RE = /(^|[-_/.:])wan(?:\d|[\w.-]*(?:video|t2v|i2v))/i;

const IMAGE_MODALITY_RE =
  /(^|[-_/.:])(image|img|gpt-image|dall-e|dalle|flux|midjourney|mj|ideogram|recraft(?:v\d+)?|seedream|kolors|sdxl|sd3|stable-diffusion|imagen|wanx|t2i|i2i|image-to-image|text-to-image)([-_/.0-9:]|$)/i;

const EMBEDDING_MODALITY_RE =
  /(^|[-_/.:])(embeddings?|embed|bge|rerank(?:er)?)([-_/.0-9:]|$)/i;
const E5_MODALITY_RE = /(^|[-_/.:])e5-/i;

const AUDIO_MODALITY_RE =
  /(^|[-_/.:])(tts|whisper|speech|audio|music|suno|udio|transcribe|transcription)([-_/.0-9:]|$)/i;

const OTHER_NON_CHAT_RE =
  /(^|[-_/.:])(moderation|realtime|ocr)([-_/.0-9:]|$)/i;

/**
 * 根据模型 ID 推断模型模态（对话 / 生图 / 生视频 / 向量 / 语音 / 其他非对话）。
 * 优先识别视频与图像生成、向量检索、语音与审核/实时/OCR 模型，避免将其混入聊天选择器或标注无效的对话工具能力。
 */
export function inferModelModality(modelId: string): ModelModality {
  const lower = modelId.trim().toLowerCase();
  if (!lower) return 'chat';
  // 先拦截 wan2.7-image / wanx-* 等明确生图模型，避免被 wan* 视频规则误捕
  if (WAN_IMAGE_RE.test(lower)) {
    return 'image';
  }
  if (
    VIDEO_MODALITY_RE.test(lower) ||
    WAN_VIDEO_RE.test(lower) ||
    lower.endsWith('-video') ||
    lower.includes('-video-')
  ) {
    return 'video';
  }
  if (
    IMAGE_MODALITY_RE.test(lower) ||
    lower.includes('-image') ||
    lower.includes('-t2i') ||
    lower.includes('-i2i')
  ) {
    return 'image';
  }
  if (
    EMBEDDING_MODALITY_RE.test(lower) ||
    E5_MODALITY_RE.test(lower) ||
    lower.includes('embedding') ||
    lower.includes('rerank')
  ) {
    return 'embedding';
  }
  if (AUDIO_MODALITY_RE.test(lower)) {
    return 'audio';
  }
  if (OTHER_NON_CHAT_RE.test(lower)) {
    return 'other';
  }
  return 'chat';
}

export interface ProviderModelEntry {
  id: string;
  label: string;
  family: string;
  modality: ModelModality;
  supportsThinking: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  maxContextTokens?: number;
  isCustomAdded?: boolean;
}

const STATIC_MODEL_BY_ID = new Map<string, ModelInfo>(
  ALL_MODELS.map((model) => [model.id, model]),
);

const THINKING_MODEL_RE =
  /(?:reasoner|\br1\b|deepseek-v4|deepseek-flash|qwq|qwen3|qwen4|thinking|(?:^|\/)o[134](?:[-_.]|$)|opus-4|sonnet-4|claude-4|claude-3[.-]7|gpt-5|kimi-k2|kimi-k3|glm-5|glm-4\.5|glm-z1|doubao-seed|minimax-m2\.5|minimax-m2\.7|minimax-m3|minimax-m4|\bm2\.5\b|\bm2\.7\b|\bm3\b|\bm4\b|gemini-2\.5|gemini-3)/i;

const VISION_MODEL_RE =
  /(?:gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-opus|claude-sonnet|claude-haiku|vision|-vl|gemini|doubao-seed|kimi-k2\.5|kimi-k3|glm-4v|glm-4\.5v|glm-5|minimax-m2\.7|minimax-m3|minimax-m4|\bm2\.7\b|\bm3\b|\bm4\b)/i;

export function inferFamilyFromId(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('claude')) {
    if (lower.includes('opus')) return 'Claude Opus';
    if (lower.includes('sonnet')) return 'Claude Sonnet';
    if (lower.includes('haiku')) return 'Claude Haiku';
    return 'Claude';
  }
  if (lower.includes('gpt-image')) return 'GPT Image';
  if (lower.includes('gpt-5')) return 'GPT-5';
  if (lower.includes('gpt-4.1')) return 'GPT-4.1';
  if (lower.includes('gpt-4o')) return 'GPT-4o';
  if (lower.includes('gpt-4')) return 'GPT-4';
  if (/^o\d|\/o\d/.test(lower)) return 'OpenAI o-Series';
  if (lower.includes('deepseek')) return 'DeepSeek';
  if (lower.includes('minimax')) return 'MiniMax';
  if (lower.includes('qwen') || lower.includes('qwq')) return 'Qwen';
  if (lower.includes('kimi') || lower.includes('moonshot')) return 'Kimi';
  if (lower.includes('glm') || lower.includes('chatglm')) return 'GLM 智谱';
  if (lower.includes('doubao') || lower.includes('seedream') || lower.includes('seedance')) {
    return '豆包 Doubao';
  }
  if (lower.includes('mimo')) return 'MiMo';
  if (lower.includes('happywan') || /(^|[-_/.:])wan(?:x|\d)/i.test(lower)) return 'Wan 万相';
  if (lower.includes('happyhorse')) return 'HappyHorse';
  if (/(^|[-_/.:])vidu/i.test(lower)) return 'Vidu';
  if (lower.includes('kling')) return 'Kling 可灵';
  if (lower.includes('sora')) return 'Sora';
  if (lower.includes('veo')) return 'Veo';
  if (lower.includes('flux')) return 'Flux';
  if (lower.includes('llama')) return 'Llama';
  if (lower.includes('gemini')) return 'Gemini';
  if (lower.includes('mistral') || lower.includes('mixtral')) return 'Mistral';
  const slashIdx = modelId.indexOf('/');
  if (slashIdx > 0) return modelId.slice(0, slashIdx);
  return '通用模型';
}

export function inferModelEntry(
  modelId: string,
  defaults?: {
    supportsThinking?: boolean;
    supportsTools?: boolean;
    isCustomAdded?: boolean;
  },
): ProviderModelEntry {
  const modality = inferModelModality(modelId);
  const staticMeta = STATIC_MODEL_BY_ID.get(modelId);
  if (staticMeta) {
    const isChat = modality === 'chat';
    return {
      id: staticMeta.id,
      label: staticMeta.label,
      family: inferFamilyFromId(staticMeta.id),
      modality,
      supportsThinking: isChat ? staticMeta.supportsThinking : false,
      supportsVision: isChat ? Boolean(staticMeta.supportsVision) : false,
      supportsTools: isChat,
      maxContextTokens: staticMeta.maxContextTokens,
      isCustomAdded: defaults?.isCustomAdded,
    };
  }

  if (modality !== 'chat') {
    return {
      id: modelId,
      label: modelId,
      family: inferFamilyFromId(modelId),
      modality,
      supportsThinking: false,
      supportsVision: false,
      supportsTools: false,
      isCustomAdded: defaults?.isCustomAdded,
    };
  }

  const lower = modelId.toLowerCase();
  const inferredThinking =
    Boolean(defaults?.supportsThinking) || THINKING_MODEL_RE.test(lower);
  const inferredVision = VISION_MODEL_RE.test(lower);

  return {
    id: modelId,
    label: modelId,
    family: inferFamilyFromId(modelId),
    modality,
    supportsThinking: inferredThinking,
    supportsVision: inferredVision,
    supportsTools: defaults?.supportsTools ?? true,
    isCustomAdded: defaults?.isCustomAdded,
  };
}

export function groupModelsByFamily(
  models: readonly ProviderModelEntry[],
): Array<{ family: string; models: ProviderModelEntry[] }> {
  const map = new Map<string, ProviderModelEntry[]>();
  for (const model of models) {
    const existing = map.get(model.family);
    if (existing) {
      existing.push(model);
    } else {
      map.set(model.family, [model]);
    }
  }
  return Array.from(map.entries()).map(([family, items]) => ({
    family,
    models: items,
  }));
}

const VALID_SECTIONS: ReadonlySet<SettingsSection> = new Set([
  'providers',
  'default-model',
  'web-search',
  'mcp',
  'tools',
  'display',
  'prompts',
  'shortcuts',
  'data',
  'about',
]);

/** 将旧 SettingsTab ('apikey' | 'models') 归一化为 Cherry Studio SettingsSection。 */
export function normalizeSettingsSection(tab?: SettingsTab): SettingsSection {
  if (!tab || tab === 'apikey') return 'providers';
  if (tab === 'models') return 'default-model';
  if (VALID_SECTIONS.has(tab)) return tab;
  return 'providers';
}
