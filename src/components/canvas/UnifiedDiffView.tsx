import { useMemo } from 'react';

import { parseUnifiedDiff } from '@/components/canvas/canvas-utils';
import { cn } from '@/lib/utils';

interface UnifiedDiffViewProps {
  diffText: string;
  className?: string;
  maxHeightClass?: string;
}

/**
 * 红绿语义 Unified Diff 渲染器（带双侧行号与 +/- 标记）
 */
export function UnifiedDiffView({
  diffText,
  className,
  maxHeightClass = 'max-h-[340px]',
}: UnifiedDiffViewProps) {
  const parsed = useMemo(() => parseUnifiedDiff(diffText), [diffText]);

  if (parsed.lines.length === 0) {
    return (
      <div
        className={cn(
          'rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground',
          className,
        )}
      >
        暂无差异内容
      </div>
    );
  }

  return (
    <div
      data-testid="unified-diff-view"
      className={cn(
        'overflow-auto rounded-md border bg-muted/20 font-mono text-[11.5px] leading-[1.6]',
        maxHeightClass,
        className,
      )}
    >
      <div className="w-full min-w-0">
        {parsed.lines.map((line, index) => {
          if (line.kind === 'meta') {
            return (
              <div
                key={index}
                className="border-b border-border/40 bg-muted/50 px-2.5 py-0.5 text-[11px] whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-muted-foreground select-all"
              >
                {line.text}
              </div>
            );
          }

          if (line.kind === 'hunk') {
            return (
              <div
                key={index}
                className="bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-accent-foreground dark:bg-primary/15"
              >
                {line.text}
              </div>
            );
          }

          const isAdd = line.kind === 'add';
          const isDel = line.kind === 'del';

          return (
            <div
              key={index}
              data-diff-kind={line.kind}
              className={cn(
                'grid grid-cols-[2rem_2rem_1.125rem_minmax(0,1fr)] items-start',
                isAdd &&
                  'bg-emerald-500/12 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-200',
                isDel && 'bg-rose-500/12 text-rose-900 dark:bg-rose-500/15 dark:text-rose-200',
                !isAdd && !isDel && 'text-foreground/85',
              )}
            >
              <span className="w-8 px-1.5 text-right text-[10.5px] text-muted-foreground/70 tabular-nums select-none">
                {line.oldLineNumber ?? ''}
              </span>
              <span className="w-8 px-1.5 text-right text-[10.5px] text-muted-foreground/70 tabular-nums select-none">
                {line.newLineNumber ?? ''}
              </span>
              <span
                className={cn(
                  'text-center font-semibold select-none',
                  isAdd && 'text-emerald-600 dark:text-emerald-400',
                  isDel && 'text-rose-600 dark:text-rose-400',
                  !isAdd && !isDel && 'text-muted-foreground/50',
                )}
              >
                {line.marker}
              </span>
              <span className="min-w-0 pr-2.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                {line.text || ' '}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
