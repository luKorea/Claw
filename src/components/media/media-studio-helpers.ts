import { inferModelModality } from '@/components/settings/providerCatalog';
import type { CustomProvider } from '@/stores/customProviders';
import type { MediaGeneration, MediaKind } from '@/types/media';
import { makeCustomModelId } from '@/types/providers';

/** 视频自动轮询最长持续时间（10 分钟后自动暂停并给出友好超时提示） */
export const VIDEO_POLL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 计算自定义服务商在媒体工坊中的可见模型列表：
 * 1. 合并 `provider.modelIds` 与设置中心新增的 `providerCustomModels[provider.id]`；
 * 2. 过滤掉 `providerHiddenModels[provider.id]` 中已隐藏的模型（同时兼容裸 ID 与 custom-model 复合 ID）；
 * 3. 若指定了 `kind`（`image` / `video`），仅返回推断模态匹配的模型。
 */
export function getVisibleCustomProviderModels(
  provider: CustomProvider,
  providerCustomModels: Readonly<Record<string, readonly string[]>>,
  providerHiddenModels: Readonly<Record<string, readonly string[]>>,
  kind?: MediaKind,
): string[] {
  const extra = providerCustomModels[provider.id] ?? [];
  const merged = Array.from(new Set([...provider.modelIds, ...extra]));
  const hidden = new Set(providerHiddenModels[provider.id] ?? []);
  const visible = merged.filter(
    (rawId) =>
      !hidden.has(rawId) && !hidden.has(makeCustomModelId(provider.id, rawId)),
  );
  if (!kind) return visible;
  return visible.filter((id) => inferModelModality(id) === kind);
}

export type MediaStatusFilter = 'all' | 'succeeded' | 'active';

export interface AspectRatioPreset {
  value: string;
  label: string;
  rectWidth: number;
  rectHeight: number;
}

export interface StarterInspiration {
  tag: string;
  prompt: string;
}

export const IMAGE_ASPECT_RATIOS: readonly AspectRatioPreset[] = [
  { value: '1:1', label: '1:1', rectWidth: 14, rectHeight: 14 },
  { value: '16:9', label: '16:9', rectWidth: 20, rectHeight: 11 },
  { value: '9:16', label: '9:16', rectWidth: 11, rectHeight: 20 },
  { value: '4:3', label: '4:3', rectWidth: 18, rectHeight: 13 },
  { value: '3:4', label: '3:4', rectWidth: 13, rectHeight: 18 },
  { value: '21:9', label: '21:9', rectWidth: 22, rectHeight: 9 },
];

export const VIDEO_ASPECT_RATIOS: readonly AspectRatioPreset[] = [
  { value: '16:9', label: '16:9', rectWidth: 20, rectHeight: 11 },
  { value: '9:16', label: '9:16', rectWidth: 11, rectHeight: 20 },
  { value: '1:1', label: '1:1', rectWidth: 14, rectHeight: 14 },
];

export const IMAGE_RESOLUTIONS = [
  { value: '1K', label: '1K' },
  { value: '2K', label: '2K HD' },
] as const;

export const IMAGE_COUNTS = [1, 2, 4] as const;

export const IMAGE_STARTER_INSPIRATIONS: readonly StarterInspiration[] = [
  {
    tag: '建筑摄影',
    prompt:
      '极简包豪斯建筑美术馆中庭，清晨斜射柔和自然光，清水混凝土与磨砂玻璃材质，中画幅静物摄影，干净高级灰调',
  },
  {
    tag: '工业设计',
    prompt:
      '桌面级工业设计智能音箱特写，阳极氧化钛灰金属与半透明翡翠光学棱镜，棚拍柔和轮廓光，85mm 浅景深商业产品摄影',
  },
  {
    tag: '现代海报',
    prompt:
      '瑞士国际主义平面设计风格海报，翡翠绿与象牙白几何构图，微妙棉纸纹理与锐利版式留白，现代艺术画册印刷质感',
  },
] as const;

export const VIDEO_STARTER_INSPIRATIONS: readonly StarterInspiration[] = [
  {
    tag: '城市光影',
    prompt:
      '黄昏时刻东京涩谷高层玻璃幕墙反射落日余晖，云层与城市车流缓慢流动，电影级 35mm 镜头，冷暖光影对比',
  },
  {
    tag: '慢镜特写',
    prompt:
      '极简陶瓷茶具特写，清澈热茶缓缓注入白瓷杯中，细腻水汽升腾，柔和侧逆光，浅景深慢动作质感',
  },
  {
    tag: '自然航拍',
    prompt:
      '清晨北大西洋玄武岩海岸线，墨绿海浪拍打黑色礁石激起细腻白沫，低空无人机平滑环绕长镜头，冷冽电影色调',
  },
] as const;

export const IMAGE_STARTER_PROMPTS = IMAGE_STARTER_INSPIRATIONS.map(
  (item) => item.prompt,
);

export const VIDEO_STARTER_PROMPTS = VIDEO_STARTER_INSPIRATIONS.map(
  (item) => item.prompt,
);

const IMAGE_POLISH_SUFFIX =
  '，电影级柔光棚拍布光，精致材质纹理细节，黄金分割克制构图，85mm 光学景深，高动态范围色彩分级，8K 锐利画质';

const VIDEO_POLISH_SUFFIX =
  '，电影级 35mm 变形宽银幕镜头，自然物理运动连续性，柔和体积光与细腻景深过渡，专业色彩分级，稳定 24fps 电影节奏';

/**
 * 润色生图提示词：保留用户核心主体，补充摄影布光、构图与材质词汇。
 */
export function enrichImagePrompt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return IMAGE_STARTER_INSPIRATIONS[0].prompt;
  }
  if (trimmed.includes('电影级柔光棚拍布光') || trimmed.includes('8K 锐利画质')) {
    return trimmed;
  }
  const cleanEnd = trimmed.replace(/[，,。.!！]+$/, '');
  return `${cleanEnd}${IMAGE_POLISH_SUFFIX}`;
}

/**
 * 润色视频分镜提示词：补充镜头语言、运动连续性与电影级光影描述。
 */
export function enrichVideoPrompt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return VIDEO_STARTER_INSPIRATIONS[0].prompt;
  }
  if (trimmed.includes('35mm 变形宽银幕镜头') || trimmed.includes('稳定 24fps')) {
    return trimmed;
  }
  const cleanEnd = trimmed.replace(/[，,。.!！]+$/, '');
  return `${cleanEnd}${VIDEO_POLISH_SUFFIX}`;
}

/**
 * 判断 URL 是否为浏览器原生 `<video>` 可直接播放的视频流或视频文件。
 */
export function isPlayableVideoUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('data:video/') || url.startsWith('blob:')) return true;
  return /\.(mp4|webm|mov|m4v|ogg)(\?.*)?$/i.test(url);
}

/**
 * 格式化相对/本地时间戳，供历史侧栏与检视弹窗使用。
 */
export function formatMediaTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const ms = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

/**
 * 为下载保存生成干净的文件名。
 */
export function buildMediaFilename(item: MediaGeneration, index = 0): string {
  const safeModel = item.model
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const url = item.outputUrls[index] ?? item.thumbnailUrl ?? '';
  const suffix = index > 0 ? `-${index + 1}` : '';
  if (item.kind === 'video') {
    const ext = isPlayableVideoUrl(url) ? 'mp4' : url.startsWith('data:image/svg') ? 'svg' : 'png';
    return `claw-video-${safeModel || 'clip'}-${item.id.slice(0, 6)}${suffix}.${ext}`;
  }
  const ext = url.startsWith('data:image/svg')
    ? 'svg'
    : url.startsWith('data:image/jpeg')
      ? 'jpg'
      : url.startsWith('data:image/webp')
        ? 'webp'
        : 'png';
  return `claw-image-${safeModel || 'art'}-${item.id.slice(0, 6)}${suffix}.${ext}`;
}

/**
 * 根据模型 ID 推断最合理的默认内置服务商（仅用于内置服务商之间的便捷联动，不覆盖自定义中转站）。
 */
export function inferBuiltinProviderForModel(modelId: string): 'openai' | 'minimaxi' {
  const lower = modelId.toLowerCase();
  if (lower.startsWith('minimax') || lower.startsWith('image-01') || lower.includes('hailuo')) {
    return 'minimaxi';
  }
  return 'openai';
}

/**
 * 读取本地图片文件为 Data URL。
 */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片内容'));
      }
    };
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 安全写入剪贴板（兼容受限浏览器预览与测试环境）。
 */
export async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  return false;
}

/**
 * 将运镜指令胶囊安全切换进分镜提示词，保证幂等与可读性。
 */
export function toggleCameraMotionInPrompt(
  prompt: string,
  prevMotion: string | null,
  nextMotion: string | null,
): string {
  let cleaned = prompt;
  if (prevMotion) {
    const prevTag = `[运镜：${prevMotion}]`;
    cleaned = cleaned.replace(prevTag, '').replace(/\s{2,}/g, ' ').trim();
  }
  if (!nextMotion) {
    return cleaned;
  }
  const nextTag = `[运镜：${nextMotion}]`;
  if (cleaned.includes(nextTag)) return cleaned;
  return cleaned ? `${cleaned} ${nextTag}` : nextTag;
}

/**
 * 从历史视频提示词中解析 `[运镜：xxx]` 标签，便于「做同款」回填运镜胶囊状态。
 */
export function extractCameraMotionFromPrompt(prompt: string): string | null {
  const match = prompt.match(/\[运镜：([^\]]+)\]/);
  return match?.[1]?.trim() || null;
}

/**
 * 根据比例值查找用于迷你图标渲染的几何尺寸。
 */
export function getAspectRatioPreset(
  ratio: string,
  presets: readonly AspectRatioPreset[],
): AspectRatioPreset {
  return (
    presets.find((item) => item.value === ratio) ?? {
      value: ratio,
      label: ratio,
      rectWidth: 16,
      rectHeight: 12,
    }
  );
}

/**
 * 将排队中 / 生成中的任务置顶显示在历史列表首位，同时保持其余作品原有时间顺序。
 */
export function prioritizeActiveMediaItems(items: readonly MediaGeneration[]): MediaGeneration[] {
  const active: MediaGeneration[] = [];
  const rest: MediaGeneration[] = [];
  for (const item of items) {
    if (item.status === 'queued' || item.status === 'running') {
      active.push(item);
    } else {
      rest.push(item);
    }
  }
  return active.length > 0 ? [...active, ...rest] : [...items];
}
