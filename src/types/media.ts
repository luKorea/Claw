/**
 * Claw 2.0 AI 视觉与媒体创作工坊（Image & Video Studio）共享类型契约
 *
 * 与 Rust 后端 `src-tauri/src/commands/media.rs` 保持严格 1:1 camelCase 对齐。
 */

export type MediaKind = 'image' | 'video';

export type MediaMode = 't2i' | 'i2i' | 't2v' | 'i2v';

export type MediaGenerationStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface MediaGeneration {
  id: string;
  kind: MediaKind;
  mode: MediaMode;
  provider: string;
  model: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio: string;
  resolution: string;
  durationSecs?: number;
  status: MediaGenerationStatus;
  progress: number;
  remoteTaskId?: string;
  outputUrls: string[];
  thumbnailUrl?: string;
  sourceImageUrl?: string;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

export interface GenerateImageInput {
  provider: string;
  model: string;
  mode: 't2i' | 'i2i';
  prompt: string;
  negativePrompt?: string;
  aspectRatio: string;
  resolution: string;
  count: number;
  sourceImageDataUrl?: string;
  strength?: number;
  baseUrlOverride?: string;
}

export interface GenerateVideoInput {
  provider: string;
  model: string;
  mode: 't2v' | 'i2v';
  prompt: string;
  aspectRatio: string;
  resolution: string;
  durationSecs: number;
  cameraMotion?: string;
  firstFrameDataUrl?: string;
  lastFrameDataUrl?: string;
  baseUrlOverride?: string;
}

export interface MediaHandoffFrame {
  url: string;
  prompt?: string;
}

export interface MediaModelPreset {
  id: string;
  label: string;
  provider: string;
  badge?: string;
  description: string;
  supportsReference?: boolean;
}

export const PRESET_IMAGE_MODELS: readonly MediaModelPreset[] = [
  {
    id: 'gpt-image-1',
    label: 'GPT Image 1',
    provider: 'openai',
    badge: '旗舰',
    description: 'OpenAI 原生多模态生图，精准构图与文字渲染',
    supportsReference: true,
  },
  {
    id: 'flux-pro-1.1',
    label: 'FLUX 1.1 Pro',
    provider: 'openai',
    badge: '写实',
    description: '超写实光影、材质与建筑摄影质感（兼容中转）',
    supportsReference: true,
  },
  {
    id: 'image-01',
    label: 'MiniMax Image-01',
    provider: 'minimaxi',
    badge: '国产',
    description: 'MiniMax 旗舰图像模型，中文语义理解出色',
    supportsReference: true,
  },
  {
    id: 'gemini-3-pro-image-preview',
    label: 'Gemini 3 Pro Image',
    provider: 'openai',
    badge: '创意',
    description: '海报设计、插画创意与多风格视觉生成（兼容中转）',
    supportsReference: true,
  },
  {
    id: 'dall-e-3',
    label: 'DALL·E 3',
    provider: 'openai',
    badge: '经典',
    description: 'OpenAI 经典高稳定文生图模型',
    supportsReference: false,
  },
] as const;

export const PRESET_VIDEO_MODELS: readonly MediaModelPreset[] = [
  {
    id: 'MiniMax-Hailuo-02',
    label: 'MiniMax Hailuo 02',
    provider: 'minimaxi',
    badge: '推荐',
    description: '海螺 02 旗舰视频模型，支持文生与首尾帧图生视频',
    supportsReference: true,
  },
  {
    id: 'sora-2',
    label: 'Sora 2',
    provider: 'openai',
    badge: '电影感',
    description: '电影级物理光影与长镜头动态生成',
    supportsReference: true,
  },
  {
    id: 'veo-3',
    label: 'Veo 3',
    provider: 'openai',
    badge: '光影',
    description: '影视级运动镜头与真实环境光效（兼容中转）',
    supportsReference: true,
  },
  {
    id: 'wan2.6-t2v',
    label: 'Wan 2.6',
    provider: 'openai',
    badge: '开源系',
    description: '通义万相 2.6 高清文生与图生视频（兼容中转）',
    supportsReference: true,
  },
  {
    id: 'kling-v2',
    label: 'Kling v2',
    provider: 'openai',
    badge: '运镜',
    description: '可灵 v2 流畅运镜与首尾帧过渡控制（兼容中转）',
    supportsReference: true,
  },
] as const;

export const IMAGE_ASPECT_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'] as const;

export const VIDEO_ASPECT_RATIOS = ['16:9', '9:16', '1:1'] as const;

export const IMAGE_RESOLUTIONS = ['1K', '2K'] as const;

export const VIDEO_RESOLUTIONS = ['720p', '1080p'] as const;

export const VIDEO_DURATIONS = [5, 8, 10] as const;

export const VIDEO_CAMERA_MOTIONS = [
  '缓慢推近',
  '环绕航拍',
  '平滑横移',
  '固定长镜',
  '手持电影感',
] as const;
