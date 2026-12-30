import { cn } from '@/lib/utils';

import type { MentionOption, SlashOption } from './types';

export interface MentionSlashPopoverProps {
  isAtOpen: boolean;
  isSlashOpen: boolean;
  text: string;
  mentionOptions: readonly MentionOption[];
  slashOptions: readonly SlashOption[];
  popoverIndex: number;
  onHoverIndex: (index: number) => void;
  onOptionRef: (index: number, element: HTMLButtonElement | null) => void;
}

/**
 * Renders the floating `@` context mention picker and `/` slash command menu above the composer.
 */
export function MentionSlashPopover({
  isAtOpen,
  isSlashOpen,
  text,
  mentionOptions,
  slashOptions,
  popoverIndex,
  onHoverIndex,
  onOptionRef,
}: MentionSlashPopoverProps) {
  return (
    <>
      {isAtOpen && (
        <div
          data-testid="at-mention-popover"
          className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl"
        >
          <div className="flex items-center justify-between border-b bg-surface-subtle px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
            <span>插入 @ 上下文引用</span>
            <span className="font-mono text-[10px]">↑↓ 选择 · ↵ 确认</span>
          </div>
          <div className="max-h-[236px] scroll-pb-2 space-y-0.5 overflow-y-auto px-1.5 pt-1.5 pb-2">
            {mentionOptions.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                没有匹配的文件、知识库或 MCP 资源
              </div>
            ) : (
              mentionOptions.map((item, idx) => {
                const Icon = item.icon;
                const active = idx === popoverIndex;
                return (
                  <button
                    key={item.id}
                    ref={(el) => onOptionRef(idx, el)}
                    type="button"
                    onMouseEnter={() => onHoverIndex(idx)}
                    onClick={() => void item.onPick()}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                      active
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-muted/70',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{item.label}</div>
                      {item.subtitle && (
                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {item.group}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {isSlashOpen && (
        <div
          data-testid="slash-command-popover"
          className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl"
        >
          <div className="flex items-center justify-between border-b bg-surface-subtle px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
            <span>工作台命令与本地 Skills</span>
            <span className="font-mono text-[10px]">↑↓ 选择 · ↵ 执行</span>
          </div>
          <div className="max-h-[248px] scroll-pb-2 space-y-0.5 overflow-y-auto px-1.5 pt-1.5 pb-2">
            {slashOptions.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                没有匹配的斜杠命令
              </div>
            ) : (
              slashOptions.map((item, idx) => {
                const Icon = item.icon;
                const active = idx === popoverIndex;
                return (
                  <button
                    key={item.id}
                    ref={(el) => onOptionRef(idx, el)}
                    type="button"
                    onMouseEnter={() => onHoverIndex(idx)}
                    onClick={() => {
                      const rest = text.trim().split(/\s+/).slice(1).join(' ');
                      void item.onExecute(rest);
                    }}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                      active
                        ? 'bg-accent text-accent-foreground'
                        : 'hover:bg-muted/70',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0 text-primary" />
                    <span className="shrink-0 font-mono font-semibold">
                      {item.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                      {item.description}
                    </span>
                    {item.badge && (
                      <span className="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </>
  );
}
