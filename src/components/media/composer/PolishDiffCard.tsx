import { CheckIcon, RefreshCwIcon, SparklesIcon } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { AnimatedInlineTray } from './AnimatedInlineTray';
import { getPolishStyleLabel } from './helpers';
import type { MediaPolishSuggestion } from './types';

export interface PolishDiffCardProps {
  suggestion: MediaPolishSuggestion | null;
  polishing: boolean;
  onAccept: () => void;
  onAppend: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

/**
 * 非破坏性 AI 润色预览与对比卡片：
 * 展示润色风格、来源（模型/本地规则）、字数变化以及采用/追加/换一版/放弃操作。
 */
export function PolishDiffCard({
  suggestion,
  polishing,
  onAccept,
  onAppend,
  onRetry,
  onDismiss,
}: PolishDiffCardProps) {
  return (
    <AnimatedInlineTray open={Boolean(suggestion)}>
      {suggestion && (
        <div className="mx-auto mb-2 max-w-[860px]">
          <div
            data-testid="polish-suggestion-card"
            className="claw-panel-enter border-primary/30 bg-card/98 space-y-2 rounded-2xl border p-3 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <SparklesIcon className="text-primary size-3.5" />
                <span className="text-foreground text-xs font-semibold">AI 润色建议</span>
                <Badge variant="secondary" className="h-4.5 px-1.5 text-[10px]">
                  {getPolishStyleLabel(suggestion.style)}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    'h-4.5 px-1.5 text-[10px]',
                    suggestion.usedLlm
                      ? 'border-primary/40 bg-primary/8 text-primary'
                      : 'text-muted-foreground',
                  )}
                >
                  {suggestion.usedLlm ? '模型润色' : '本地规则'}
                </Badge>
              </div>

              {suggestion.originalPrompt.trim().length > 0 && (
                <span className="text-muted-foreground font-mono text-[10.5px] tabular-nums">
                  {suggestion.originalPrompt.trim().length} 字 → {suggestion.prompt.length} 字
                </span>
              )}
            </div>

            <div className="border-border/65 bg-muted/35 text-foreground max-h-28 overflow-y-auto rounded-xl border px-3 py-2 text-xs leading-relaxed">
              {suggestion.prompt}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                type="button"
                size="sm"
                className="bg-primary text-primary-foreground hover:bg-primary/90 h-7 gap-1 rounded-lg px-2.5 text-xs"
                onClick={onAccept}
              >
                <CheckIcon className="size-3" />
                <span>采用润色</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-lg px-2.5 text-xs"
                onClick={onAppend}
              >
                追加补充
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={polishing}
                className="text-muted-foreground hover:text-foreground h-7 gap-1 rounded-lg px-2 text-xs"
                onClick={onRetry}
              >
                <RefreshCwIcon className={cn('size-3', polishing && 'animate-spin')} />
                <span>换一版</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:text-foreground h-7 rounded-lg px-2 text-xs"
                onClick={onDismiss}
              >
                放弃
              </Button>
            </div>
          </div>
        </div>
      )}
    </AnimatedInlineTray>
  );
}
