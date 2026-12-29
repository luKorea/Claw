import { useEffect, useRef, useState } from 'react';
import { BrainIcon, CheckIcon, ChevronRightIcon, CopyIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

export interface ThinkingBlockProps {
  text: string;
  /** 是否仍在流式输出 */
  streaming?: boolean;
  /** 助手是否已开始输出正文或工具调用（正文到达后平滑自动折叠） */
  hasAnswer?: boolean;
  defaultOpen?: boolean;
  /** 紧凑模式（如多模型 Arena 窄列） */
  compact?: boolean;
}

function formatThinkingSeconds(ms: number): string {
  const secs = Math.max(0.1, ms / 1000);
  return `${secs.toFixed(1)}s`;
}

/**
 * 商业级深度思考面板（对标 Cherry Studio / Claude Desktop）
 *
 * - 流式思考期（`streaming && !hasAnswer`）自动展开，呈现动态呼吸点、实时计时、字数统计与限高贴底滚动；
 * - 正文开始或流式结束后平滑自动折叠；
 * - 通过 `userToggledRef` 严格尊重用户手动展开/收起状态，绝不反向覆盖用户操作；
 * - 标题栏右侧支持一键复制思考过程（带「已复制」状态反馈）。
 */
export function ThinkingBlock({
  text,
  streaming = false,
  hasAnswer = false,
  defaultOpen = false,
  compact = false,
}: ThinkingBlockProps) {
  const isThinkingActive = Boolean(streaming && !hasAnswer);
  const userToggledRef = useRef(false);

  const [open, setOpen] = useState<boolean>(() =>
    Boolean(defaultOpen || isThinkingActive),
  );
  const [copied, setCopied] = useState(false);

  // 实时计时：仅在观察到流式思考开始时计时并在思考结束时定格，不伪造历史消息耗时
  const startedAtRef = useRef<number | null>(isThinkingActive ? Date.now() : null);
  const [elapsedMs, setElapsedMs] = useState<number>(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isStickyBottomRef = useRef(true);

  useEffect(() => {
    if (isThinkingActive) {
      if (startedAtRef.current === null) {
        startedAtRef.current = Date.now();
      }
      const tick = () => {
        if (startedAtRef.current !== null) {
          setElapsedMs(Date.now() - startedAtRef.current);
        }
      };
      tick();
      const timer = window.setInterval(tick, 100);
      return () => window.clearInterval(timer);
    }

    if (startedAtRef.current !== null) {
      setElapsedMs((prev) =>
        Math.max(prev, Date.now() - (startedAtRef.current ?? Date.now())),
      );
    }
    return undefined;
  }, [isThinkingActive]);

  // 生命周期自动展开/折叠（绝不覆盖用户手动切换）
  useEffect(() => {
    if (userToggledRef.current) return;
    if (defaultOpen) {
      setOpen(true);
      return;
    }
    if (isThinkingActive) {
      setOpen(true);
      return;
    }
    setOpen(false);
  }, [defaultOpen, isThinkingActive, hasAnswer, streaming]);

  // 流式思考内容增长时，在用户未上滑的前提下瞬时贴底跟随
  useEffect(() => {
    if (!open || !isThinkingActive || !isStickyBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [text, open, isThinkingActive]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleToggle = () => {
    userToggledRef.current = true;
    setOpen((prev) => !prev);
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    isStickyBottomRef.current = distance <= 24;
  };

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!text.trim()) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // ignore clipboard errors
    }
  };

  const charCount = text.trim().length;
  const durationLabel = elapsedMs > 0 ? formatThinkingSeconds(elapsedMs) : null;

  const statusParts: string[] = [];
  if (isThinkingActive) {
    statusParts.push('深度思考中');
    if (durationLabel) statusParts.push(durationLabel);
    if (charCount > 0) statusParts.push(`${charCount} 字`);
  } else {
    statusParts.push(durationLabel ? `已深度思考 ${durationLabel}` : '已深度思考');
    if (charCount > 0) statusParts.push(`${charCount} 字`);
  }
  const summaryLabel = statusParts.join(' · ');

  return (
    <div
      data-testid="thinking-block"
      data-state={open ? 'open' : 'closed'}
      data-streaming={isThinkingActive ? 'true' : 'false'}
      className={cn(
        'my-2 overflow-hidden rounded-xl border transition-colors duration-200',
        isThinkingActive
          ? 'border-primary/30 bg-primary/[0.04] dark:border-primary/35 dark:bg-primary/[0.07]'
          : 'border-border/80 bg-surface-subtle/75 dark:border-white/10 dark:bg-surface-elevated/55',
      )}
    >
      {/* 标题栏 */}
      <div
        className={cn(
          'flex items-center gap-1.5 pr-2',
          compact ? 'min-h-7' : 'min-h-8.5',
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          data-testid="thinking-block-toggle"
          onClick={handleToggle}
          className={cn(
            'flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left transition-colors duration-150 hover:bg-muted/45',
            compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs',
          )}
        >
          <ChevronRightIcon
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
              open && 'rotate-90 text-foreground/80',
            )}
          />

          <span className="relative flex size-3.5 shrink-0 items-center justify-center">
            <BrainIcon
              className={cn(
                'size-3.5 transition-colors',
                isThinkingActive ? 'text-primary' : 'text-muted-foreground',
              )}
            />
          </span>

          {isThinkingActive && (
            <span
              data-testid="thinking-pulse-dot"
              aria-hidden="true"
              className="relative flex size-2 shrink-0"
            >
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-65" />
              <span className="relative inline-flex size-2 rounded-full bg-primary" />
            </span>
          )}

          <span
            data-testid="thinking-summary-label"
            className={cn(
              'tabular-nums min-w-0 flex-1 truncate font-medium',
              isThinkingActive
                ? 'text-accent-foreground'
                : 'text-foreground/80',
            )}
          >
            {summaryLabel}
          </span>
        </button>

        {charCount > 0 && (
          <button
            type="button"
            aria-label={copied ? '已复制思考过程' : '复制思考过程'}
            title={copied ? '已复制思考过程' : '复制思考过程'}
            onClick={(e) => void handleCopy(e)}
            className={cn(
              'claw-press inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors',
              copied
                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {copied ? (
              <>
                <CheckIcon className="size-3 shrink-0" />
                <span>已复制</span>
              </>
            ) : (
              <CopyIcon className="size-3 shrink-0" />
            )}
          </button>
        )}
      </div>

      {/* 平滑折叠内容区（.claw-accordion） */}
      <div
        className="claw-accordion"
        data-open={open ? 'true' : 'false'}
        aria-hidden={!open || undefined}
      >
        <div className="claw-accordion-inner">
          <div
            className={cn(
              'border-t',
              isThinkingActive
                ? 'border-primary/15 dark:border-primary/20'
                : 'border-border/60 dark:border-white/8',
              compact ? 'px-2.5 py-2' : 'px-3.5 py-2.5',
            )}
          >
            <div
              ref={scrollRef}
              onScroll={handleScroll}
              data-testid="thinking-scroll-body"
              className={cn(
                'overflow-y-auto border-l-2 pl-3 text-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-muted-foreground/95',
                isThinkingActive
                  ? 'border-primary/45'
                  : 'border-muted-foreground/25 dark:border-white/15',
                compact ? 'max-h-48' : 'max-h-72',
              )}
            >
              {text || (isThinkingActive ? '正在推演思路…' : '')}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
