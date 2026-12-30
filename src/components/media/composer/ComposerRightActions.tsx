import { CheckIcon, ChevronDownIcon, FilmIcon, ImageIcon, SparklesIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import type { MediaPolishStyle } from '@/lib/media';
import { cn } from '@/lib/utils';

import { getPolishStyleLabel, POLISH_STYLE_OPTIONS } from './helpers';

export interface ComposerRightActionsProps {
  isImage: boolean;
  submitting: boolean;
  polishing: boolean;
  polishStyle: MediaPolishStyle;
  polishMenuOpen: boolean;
  onPolishMenuOpenChange: (open: boolean) => void;
  onChangePolishStyle: (style: MediaPolishStyle) => void;
  onPolish: (styleOverride?: MediaPolishStyle) => Promise<void> | void;
  onTriggerSubmit: () => void;
}

/**
 * 胶囊创作器右下角主操作组：分段式 AI 润色（含风格下拉选择）+ 主提交按钮（生成图片/生成视频）。
 */
export function ComposerRightActions({
  isImage,
  submitting,
  polishing,
  polishStyle,
  polishMenuOpen,
  onPolishMenuOpenChange,
  onChangePolishStyle,
  onPolish,
  onTriggerSubmit,
}: ComposerRightActionsProps) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 @[600px]:gap-1.5">
      <div className="border-border/70 bg-muted/35 inline-flex items-center rounded-full border p-0.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={polishing || submitting}
          aria-label="AI 润色"
          onClick={() => void onPolish(polishStyle)}
          className="text-muted-foreground hover:bg-primary/10 hover:text-primary h-6 gap-1 rounded-l-full rounded-r-sm px-2 text-xs whitespace-nowrap @[600px]:h-7 @[600px]:px-2"
        >
          {polishing ? (
            <Spinner className="text-primary size-3.5 shrink-0" />
          ) : (
            <SparklesIcon className="text-primary size-3.5 shrink-0" />
          )}
          <span>{polishing ? '润色中…' : 'AI 润色'}</span>
          {polishStyle !== 'auto' && !polishing && (
            <span className="text-primary/80 hidden text-[10.5px] @[600px]:inline">
              · {getPolishStyleLabel(polishStyle)}
            </span>
          )}
        </Button>

        <Popover open={polishMenuOpen} onOpenChange={onPolishMenuOpenChange}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="选择润色风格"
              disabled={polishing || submitting}
              className="claw-press text-muted-foreground hover:bg-primary/10 hover:text-primary inline-flex h-6 w-5 cursor-pointer items-center justify-center rounded-r-full transition-colors disabled:opacity-50 @[600px]:h-7 @[600px]:w-6"
            >
              <ChevronDownIcon className="size-3" />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            side="top"
            sideOffset={8}
            className="w-56 space-y-1 rounded-xl p-1.5"
          >
            <div className="text-muted-foreground px-2 py-1 text-[11px] font-semibold">
              润色风格（预览后决定是否采用）
            </div>
            {POLISH_STYLE_OPTIONS.map((opt) => {
              const active = polishStyle === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    onChangePolishStyle(opt.value);
                    onPolishMenuOpenChange(false);
                    void onPolish(opt.value);
                  }}
                  className={cn(
                    'claw-press flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                    active ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted/70',
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-xs font-medium">{opt.label}</span>
                    <span className="text-muted-foreground block text-[10.5px]">
                      {opt.description}
                    </span>
                  </span>
                  {active && <CheckIcon className="mt-0.5 size-3.5 shrink-0" />}
                </button>
              );
            })}
          </PopoverContent>
        </Popover>
      </div>

      <Button
        type="button"
        size="sm"
        disabled={submitting}
        onClick={onTriggerSubmit}
        className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 gap-1.5 rounded-xl px-3 text-xs font-medium whitespace-nowrap shadow-2xs @[600px]:h-8 @[600px]:px-3.5"
      >
        {submitting ? (
          <>
            <Spinner className="size-3.5" />
            <span>{isImage ? '生成中…' : '提交中…'}</span>
          </>
        ) : isImage ? (
          <>
            <ImageIcon className="size-3.5" />
            <span>生成图片</span>
          </>
        ) : (
          <>
            <FilmIcon className="size-3.5" />
            <span>生成视频</span>
          </>
        )}
      </Button>
    </div>
  );
}
