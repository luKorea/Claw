import type { MediaPolishStyle } from '@/lib/media';

import type { PolishStyleOption } from './types';

/** 生视频单段可选时长（秒）：按上游模型族智能映射或透传。 */
export const VIDEO_DURATIONS = [5, 8, 10, 15] as const;

/** AI 润色可选风格列表。 */
export const POLISH_STYLE_OPTIONS: readonly PolishStyleOption[] = [
  { value: 'auto', label: '智能优化', description: '综合构图、光影与材质层次' },
  { value: 'cinematic', label: '电影写实', description: '电影镜头焦段、氛围光与胶片感' },
  { value: 'commercial', label: '商业摄影', description: '棚拍布光、干净质感与产品细节' },
  { value: 'concept', label: '概念原画', description: '艺术张力、风格化与场景世界观' },
  { value: 'concise', label: '精简提炼', description: '剔除冗余，保留核心视觉关键词' },
] as const;

/** 胶囊底部参数按钮通用基础样式。 */
export const PILL_BASE_CLASS =
  'claw-press group inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-border/80 bg-muted/40 px-2 text-[11.5px] font-medium whitespace-nowrap text-foreground/85 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-border hover:bg-muted/80 hover:text-foreground data-[state=open]:border-primary/45 data-[state=open]:bg-primary/8 data-[state=open]:text-foreground @[720px]:text-xs cursor-pointer';

/** 胶囊底部参数按钮高亮激活样式。 */
export const PILL_ACTIVE_CLASS =
  'border-primary/45 bg-primary/10 text-primary hover:border-primary/60 hover:bg-primary/15 hover:text-primary';

/**
 * 将字节数格式化为人类可读的大小标签（B / KB / MB）。
 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 根据润色风格枚举返回中文展示标签。
 */
export function getPolishStyleLabel(style: MediaPolishStyle): string {
  return POLISH_STYLE_OPTIONS.find((item) => item.value === style)?.label ?? '智能优化';
}
