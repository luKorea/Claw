import {
  AudioLinesIcon,
  BrainIcon,
  DatabaseIcon,
  EyeIcon,
  FilmIcon,
  ImageIcon,
  WrenchIcon,
} from 'lucide-react';

import type { ProviderModelEntry } from '@/components/settings/providerCatalog';
import { Badge } from '@/components/ui/badge';

/** 渲染模型的模态与对话能力徽章（生图/生视频/向量/语音 或 推理/视觉/工具）。 */
export function ModelCapabilityBadges({ model }: { model: ProviderModelEntry }) {
  if (model.modality === 'image') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-sky-500/30 bg-sky-500/8 px-1.5 py-0 text-[10px] text-sky-700 dark:text-sky-300"
      >
        <ImageIcon className="size-2.5" />
        生图
      </Badge>
    );
  }
  if (model.modality === 'video') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-violet-500/30 bg-violet-500/8 px-1.5 py-0 text-[10px] text-violet-700 dark:text-violet-300"
      >
        <FilmIcon className="size-2.5" />
        生视频
      </Badge>
    );
  }
  if (model.modality === 'embedding') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-border bg-muted/60 px-1.5 py-0 text-[10px] text-muted-foreground"
      >
        <DatabaseIcon className="size-2.5" />
        向量
      </Badge>
    );
  }
  if (model.modality === 'audio') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 gap-0.5 whitespace-nowrap border-teal-500/30 bg-teal-500/8 px-1.5 py-0 text-[10px] text-teal-700 dark:text-teal-300"
      >
        <AudioLinesIcon className="size-2.5" />
        语音
      </Badge>
    );
  }

  return (
    <>
      {model.supportsThinking && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-indigo-500/30 bg-indigo-500/8 px-1.5 py-0 text-[10px] text-indigo-700 dark:text-indigo-300"
        >
          <BrainIcon className="size-2.5" />
          推理
        </Badge>
      )}
      {model.supportsVision && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-emerald-500/30 bg-emerald-500/8 px-1.5 py-0 text-[10px] text-emerald-700 dark:text-emerald-300"
        >
          <EyeIcon className="size-2.5" />
          视觉
        </Badge>
      )}
      {model.supportsTools && (
        <Badge
          variant="outline"
          className="shrink-0 gap-0.5 whitespace-nowrap border-amber-500/30 bg-amber-500/8 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
        >
          <WrenchIcon className="size-2.5" />
          工具
        </Badge>
      )}
    </>
  );
}
