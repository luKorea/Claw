import { CameraIcon, CheckIcon, ChevronDownIcon } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { CustomProvider } from '@/stores/customProviders';
import {
  PRESET_IMAGE_MODELS,
  PRESET_VIDEO_MODELS,
  VIDEO_CAMERA_MOTIONS,
  VIDEO_RESOLUTIONS,
} from '@/types/media';

import { type AspectRatioPreset, IMAGE_COUNTS, IMAGE_RESOLUTIONS } from '../media-studio-helpers';
import { PILL_ACTIVE_CLASS, PILL_BASE_CLASS, VIDEO_DURATIONS } from './helpers';

export interface ModelProviderPopoverProps {
  isImage: boolean;
  activeModel: string;
  imageProvider: string;
  videoProvider: string;
  enabledCustomProviders: readonly CustomProvider[];
  selectedCustomModels: readonly string[];
  onChangeImageProvider: (provider: string) => void;
  onChangeVideoProvider: (provider: string) => void;
  onChangeImageModel: (model: string, presetProvider?: string) => void;
  onChangeVideoModel: (model: string, presetProvider?: string) => void;
}

/**
 * 服务商与模型选择 Popover 胶囊：支持内置/自定义中转商切换、同步模型芯片、推荐预设与自定义模型 ID 输入。
 */
export function ModelProviderPopover({
  isImage,
  activeModel,
  imageProvider,
  videoProvider,
  enabledCustomProviders,
  selectedCustomModels,
  onChangeImageProvider,
  onChangeVideoProvider,
  onChangeImageModel,
  onChangeVideoModel,
}: ModelProviderPopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="选择生成模型" className={PILL_BASE_CLASS}>
          <span className="bg-primary size-1.5 shrink-0 rounded-full" />
          <span className="max-w-[104px] truncate font-mono text-[11.5px] @[640px]:max-w-[120px]">
            {activeModel || '未选模型'}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-80 space-y-3 rounded-xl p-3.5"
      >
        <div className="space-y-1.5">
          <Label className="text-foreground/90 text-xs font-semibold">服务商</Label>
          {isImage ? (
            <Select value={imageProvider} onValueChange={onChangeImageProvider}>
              <SelectTrigger aria-label="服务商" className="bg-background h-8.5 text-xs">
                <SelectValue placeholder="选择服务商" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai">OpenAI（兼容标准接口）</SelectItem>
                <SelectItem value="minimaxi">MiniMax（Image-01）</SelectItem>
                {enabledCustomProviders.map((cp) => (
                  <SelectItem key={cp.id} value={cp.id}>
                    {cp.name}（自定义中转）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Select value={videoProvider} onValueChange={onChangeVideoProvider}>
              <SelectTrigger aria-label="服务商" className="bg-background h-8.5 text-xs">
                <SelectValue placeholder="选择服务商" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="minimaxi">MiniMax（海螺视频）</SelectItem>
                <SelectItem value="openai">OpenAI / 兼容视频接口</SelectItem>
                {enabledCustomProviders.map((cp) => (
                  <SelectItem key={cp.id} value={cp.id}>
                    {cp.name}（自定义中转）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {/* Synced Custom Relay Models */}
        {selectedCustomModels.length > 0 && (
          <div className="space-y-1.5">
            <span className="text-primary text-[11px] font-medium">
              当前中转站可用模型 ({selectedCustomModels.length})
            </span>
            <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
              {selectedCustomModels.map((modelId) => {
                const active = activeModel === modelId;
                return (
                  <button
                    key={modelId}
                    type="button"
                    onClick={() =>
                      isImage ? onChangeImageModel(modelId) : onChangeVideoModel(modelId)
                    }
                    className={cn(
                      'claw-press cursor-pointer rounded-lg border px-2 py-1 font-mono text-[11px] leading-none transition-all duration-150',
                      active
                        ? 'border-primary/45 bg-primary/10 text-primary font-medium'
                        : 'border-border/60 bg-muted/35 text-muted-foreground hover:border-border hover:bg-muted/70 hover:text-foreground',
                    )}
                  >
                    {modelId}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Recommended Model Presets */}
        <div className="space-y-1.5">
          <span className="text-muted-foreground text-[11px] font-medium">推荐预设模型</span>
          <div className="flex flex-col gap-1">
            {(isImage ? PRESET_IMAGE_MODELS : PRESET_VIDEO_MODELS).map((chip) => {
              const active = activeModel === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  title={chip.description}
                  aria-pressed={active}
                  onClick={() =>
                    isImage
                      ? onChangeImageModel(chip.id, chip.provider)
                      : onChangeVideoModel(chip.id, chip.provider)
                  }
                  className={cn(
                    'claw-press flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-all duration-150',
                    active
                      ? 'border-primary/40 bg-primary/[0.08] text-primary shadow-2xs'
                      : 'border-transparent bg-muted/40 text-foreground/90 hover:border-border/75 hover:bg-muted/70',
                  )}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate font-mono text-[11.5px] leading-tight font-medium">
                      {chip.id}
                    </span>
                    {chip.description && (
                      <span
                        className={cn(
                          'truncate text-[10px] leading-tight',
                          active ? 'text-primary/75' : 'text-muted-foreground/80',
                        )}
                      >
                        {chip.description}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {chip.badge && (
                      <span
                        className={cn(
                          'inline-flex h-4.5 items-center rounded-md border px-1.5 font-sans text-[10px] leading-none font-medium',
                          active
                            ? 'border-primary/20 bg-primary/12 text-primary'
                            : 'border-border/60 bg-background/85 text-muted-foreground',
                        )}
                      >
                        {chip.badge}
                      </span>
                    )}
                    {active && (
                      <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Custom Model ID Input */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <Label
              htmlFor="capsule-custom-model-id"
              className="text-foreground/90 text-xs font-semibold"
            >
              模型 ID
            </Label>
            <span className="text-muted-foreground text-[10px]">支持任意中转模型 ID</span>
          </div>
          <Input
            id="capsule-custom-model-id"
            aria-label="模型 ID"
            value={activeModel}
            onChange={(e) =>
              isImage ? onChangeImageModel(e.target.value) : onChangeVideoModel(e.target.value)
            }
            placeholder={
              isImage ? '如 qwen-image-2.0 / gpt-image-1' : '如 wan3.0-video / MiniMax-Hailuo-02'
            }
            className="bg-background h-8 font-mono text-xs"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface AspectRatioPopoverProps {
  activeAspectRatio: string;
  currentRatioPreset: AspectRatioPreset;
  ratioPresets: readonly AspectRatioPreset[];
  onChangeAspectRatio: (ratio: string) => void;
}

/**
 * 画面比例选择 Popover 胶囊，附带几何比例微缩预览框。
 */
export function AspectRatioPopover({
  activeAspectRatio,
  currentRatioPreset,
  ratioPresets,
  onChangeAspectRatio,
}: AspectRatioPopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="选择画面比例" className={PILL_BASE_CLASS}>
          <span
            aria-hidden="true"
            style={{
              width: `${Math.max(8, Math.round(currentRatioPreset.rectWidth * 0.65))}px`,
              height: `${Math.max(8, Math.round(currentRatioPreset.rectHeight * 0.65))}px`,
            }}
            className="inline-block rounded-[2px] border-[1.5px] border-current opacity-80 transition-all duration-150"
          />
          <span className="font-mono text-[11.5px] tabular-nums">{activeAspectRatio}</span>
          <ChevronDownIcon className="size-3 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-64 space-y-2 rounded-xl p-3"
      >
        <div className="flex items-center justify-between">
          <span className="text-foreground/90 text-xs font-semibold">画面比例</span>
          <span className="text-muted-foreground font-mono text-[11px] tabular-nums">
            {activeAspectRatio}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {ratioPresets.map((ratio) => {
            const active = activeAspectRatio === ratio.value;
            return (
              <button
                key={ratio.value}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeAspectRatio(ratio.value)}
                className={cn(
                  'claw-press flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border py-2 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  active
                    ? 'border-primary bg-primary/10 text-primary ring-primary/20 ring-1'
                    : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                )}
              >
                <span className="flex h-4.5 items-center justify-center">
                  <span
                    aria-hidden="true"
                    style={{
                      width: `${Math.round(ratio.rectWidth * 0.85)}px`,
                      height: `${Math.round(ratio.rectHeight * 0.85)}px`,
                    }}
                    className={cn(
                      'block rounded-[2px] border-[1.5px] transition-colors duration-150',
                      active ? 'border-primary bg-primary/20' : 'bg-muted/60 border-current/70',
                    )}
                  />
                </span>
                <span className="font-mono text-[11px] font-medium tabular-nums">
                  {ratio.label}
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface QualityDurationPopoverProps {
  isImage: boolean;
  imageResolution: string;
  imageCount: number;
  videoDurationSecs: number;
  videoResolution: string;
  onChangeImageResolution: (res: string) => void;
  onChangeImageCount: (count: number) => void;
  onChangeVideoDuration: (secs: number) => void;
  onChangeVideoResolution: (res: string) => void;
}

/**
 * 清晰度与数量（生图）/ 时长与清晰度（生视频）分段滑块 Popover 胶囊。
 */
export function QualityDurationPopover({
  isImage,
  imageResolution,
  imageCount,
  videoDurationSecs,
  videoResolution,
  onChangeImageResolution,
  onChangeImageCount,
  onChangeVideoDuration,
  onChangeVideoResolution,
}: QualityDurationPopoverProps) {
  const imageResolutionIdx = Math.max(
    0,
    IMAGE_RESOLUTIONS.findIndex((res) => res.value === imageResolution),
  );
  const imageCountIdx = Math.max(
    0,
    IMAGE_COUNTS.findIndex((num) => num === imageCount),
  );
  const videoDurationIdx = Math.max(
    0,
    VIDEO_DURATIONS.findIndex((sec) => sec === videoDurationSecs),
  );
  const videoResolutionIdx = Math.max(
    0,
    VIDEO_RESOLUTIONS.findIndex((res) => res === videoResolution),
  );

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={isImage ? '清晰度与数量' : '时长与清晰度'}
          className={PILL_BASE_CLASS}
        >
          <span className="font-mono text-[11.5px] tabular-nums">
            {isImage
              ? `${imageResolution} · ${imageCount}张`
              : `${videoDurationSecs}s · ${videoResolution}`}
          </span>
          <ChevronDownIcon className="size-3 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-60 space-y-3 rounded-xl p-3"
      >
        {isImage ? (
          <>
            <div className="space-y-1.5">
              <span className="text-foreground/90 text-xs font-semibold">输出清晰度</span>
              <div className="bg-muted/55 relative isolate grid grid-cols-2 rounded-lg p-0.5">
                <span
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${imageResolutionIdx * 100}%, 0, 0)`,
                  }}
                  className="bg-background dark:bg-surface-elevated pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
                {IMAGE_RESOLUTIONS.map((res) => {
                  const active = imageResolution === res.value;
                  return (
                    <button
                      key={res.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeImageResolution(res.value)}
                      className={cn(
                        'claw-press relative z-10 h-7 cursor-pointer rounded-md text-xs font-medium transition-colors duration-150',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {res.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-foreground/90 text-xs font-semibold">生成数量</span>
              <div className="bg-muted/55 relative isolate grid grid-cols-3 rounded-lg p-0.5">
                <span
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${imageCountIdx * 100}%, 0, 0)`,
                  }}
                  className="bg-background dark:bg-surface-elevated pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
                {IMAGE_COUNTS.map((num) => {
                  const active = imageCount === num;
                  return (
                    <button
                      key={num}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeImageCount(num)}
                      className={cn(
                        'claw-press relative z-10 h-7 cursor-pointer rounded-md font-mono text-xs font-medium tabular-nums transition-colors duration-150',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {num}张
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <span className="text-foreground/90 text-xs font-semibold">视频时长</span>
              <div className="bg-muted/55 relative isolate grid grid-cols-4 rounded-lg p-0.5">
                <span
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${videoDurationIdx * 100}%, 0, 0)`,
                  }}
                  className="bg-background dark:bg-surface-elevated pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/4)] rounded-md shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
                {VIDEO_DURATIONS.map((sec) => {
                  const active = videoDurationSecs === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeVideoDuration(sec)}
                      className={cn(
                        'claw-press relative z-10 h-7 cursor-pointer rounded-md font-mono text-xs font-medium tabular-nums transition-colors duration-150',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {sec}s
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-foreground/90 text-xs font-semibold">清晰度</span>
              <div className="bg-muted/55 relative isolate grid grid-cols-2 rounded-lg p-0.5">
                <span
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${videoResolutionIdx * 100}%, 0, 0)`,
                  }}
                  className="bg-background dark:bg-surface-elevated pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
                />
                {VIDEO_RESOLUTIONS.map((res) => {
                  const active = videoResolution === res;
                  return (
                    <button
                      key={res}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeVideoResolution(res)}
                      className={cn(
                        'claw-press relative z-10 h-7 cursor-pointer rounded-md font-mono text-xs font-medium tabular-nums transition-colors duration-150',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {res}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export interface CameraMotionPopoverProps {
  cameraMotion: string | null;
  onToggleCameraMotion: (motion: string) => void;
}

/**
 * 生视频镜头运动指令选择 Popover 胶囊。
 */
export function CameraMotionPopover({
  cameraMotion,
  onToggleCameraMotion,
}: CameraMotionPopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="选择运镜指令"
          className={cn(PILL_BASE_CLASS, cameraMotion && PILL_ACTIVE_CLASS)}
        >
          <CameraIcon className="size-3.5 shrink-0" />
          <span className="max-w-[84px] truncate @[780px]:max-w-[104px]">
            运镜{cameraMotion ? ` · ${cameraMotion}` : ''}
          </span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-65 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        className="w-60 space-y-2.5 rounded-xl p-3"
      >
        <div className="flex items-center justify-between">
          <span className="text-foreground/90 text-xs font-semibold">镜头运动指令</span>
          {cameraMotion && (
            <button
              type="button"
              onClick={() => onToggleCameraMotion(cameraMotion)}
              className="claw-press text-muted-foreground hover:text-foreground cursor-pointer text-[11px] transition-colors"
            >
              清除
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {VIDEO_CAMERA_MOTIONS.map((motion) => {
            const active = cameraMotion === motion;
            return (
              <button
                key={motion}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleCameraMotion(motion)}
                className={cn(
                  'claw-press cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all duration-150',
                  active
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border/80 bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                )}
              >
                {motion}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
