import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
} from 'lucide-react';

import { formatDurationMs } from '@/components/canvas/canvas-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useApprovalsStore, type ShellRunBuffer } from '@/stores/approvals';

function renderStatusBadge(run: ShellRunBuffer) {
  switch (run.status) {
    case 'running':
      return (
        <Badge
          variant="outline"
          className="gap-1 border-primary/45 bg-primary/15 px-1.5 py-0 font-mono text-[10.5px] text-primary"
        >
          <Spinner size="sm" className="size-2.5" />
          <span>运行中</span>
        </Badge>
      );
    case 'done':
      return (
        <Badge
          variant="outline"
          className="border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0 font-mono text-[10.5px] text-emerald-300 tabular-nums"
        >
          exit {run.exitCode ?? 0}
        </Badge>
      );
    case 'failed':
      return (
        <Badge
          variant="outline"
          className="border-rose-500/45 bg-rose-500/15 px-1.5 py-0 font-mono text-[10.5px] text-rose-300 tabular-nums"
        >
          exit {run.exitCode ?? 1}
        </Badge>
      );
    case 'cancelled':
      return (
        <Badge
          variant="outline"
          className="border-amber-500/45 bg-amber-500/15 px-1.5 py-0 font-mono text-[10.5px] text-amber-300"
        >
          已终止
        </Badge>
      );
  }
}

/**
 * 右侧画布 — 实时 Shell 终端输出面板（Obsidian 暗黑终端质感）
 */
export function TerminalPanel() {
  const shellRuns = useApprovalsStore((s) => s.shellRuns);
  const shellRunOrder = useApprovalsStore((s) => s.shellRunOrder);
  const activeShellRunId = useApprovalsStore((s) => s.activeShellRunId);
  const setActiveShellRunId = useApprovalsStore((s) => s.setActiveShellRunId);
  const cancelShellRun = useApprovalsStore((s) => s.cancelShellRun);
  const clearShellRuns = useApprovalsStore((s) => s.clearShellRuns);

  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const outputRef = useRef<HTMLDivElement>(null);
  const isStickyBottomRef = useRef(true);

  const orderedRuns = useMemo(() => {
    const seen = new Set<string>();
    const list: ShellRunBuffer[] = [];
    for (const id of shellRunOrder) {
      const run = shellRuns[id];
      if (run) {
        list.push(run);
        seen.add(id);
      }
    }
    for (const run of Object.values(shellRuns)) {
      if (!seen.has(run.runId)) {
        list.push(run);
      }
    }
    return list;
  }, [shellRuns, shellRunOrder]);

  const activeRun = useMemo(() => {
    if (orderedRuns.length === 0) return null;
    if (activeShellRunId && shellRuns[activeShellRunId]) {
      return shellRuns[activeShellRunId]!;
    }
    return orderedRuns[0] ?? null;
  }, [orderedRuns, activeShellRunId, shellRuns]);

  const runningCount = useMemo(
    () => orderedRuns.filter((r) => r.status === 'running').length,
    [orderedRuns],
  );

  // 切换终端任务时重置贴底状态
  useEffect(() => {
    isStickyBottomRef.current = true;
    setShowJumpBottom(false);
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeRun?.runId]);

  // 智能贴底：仅当用户位于底部（<= 36px）时自动跟随输出，用户上滑查看日志绝不强拉
  useEffect(() => {
    if (!isStickyBottomRef.current) return;
    const el = outputRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeRun?.output.length]);

  const handleOutputScroll = useCallback(() => {
    const el = outputRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 36;
    isStickyBottomRef.current = nearBottom;
    setShowJumpBottom(!nearBottom);
  }, []);

  const handleJumpBottom = useCallback(() => {
    isStickyBottomRef.current = true;
    setShowJumpBottom(false);
    const el = outputRef.current;
    if (!el) return;
    if (typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCancel = async (runId: string) => {
    if (cancellingId === runId) return;
    setCancellingId(runId);
    try {
      await cancelShellRun(runId);
    } finally {
      setCancellingId(null);
    }
  };

  const handleCopyOutput = async () => {
    if (!activeRun) return;
    const text = activeRun.output.map((chunk) => chunk.chunk).join('');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // ignore
    }
  };

  if (orderedRuns.length === 0 || !activeRun) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
        <div className="flex size-10 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground">
          <TerminalIcon className="size-4" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">暂无终端执行记录</p>
          <p className="max-w-[260px] text-xs leading-relaxed text-muted-foreground">
            当 Agent 执行{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">run_shell</code>{' '}
            命令时，stdout/stderr 流、耗时与退出码会实时呈现在此处。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
      {/* 顶部控制栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground tabular-nums">
            共 {orderedRuns.length} 次执行
          </span>
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-accent-foreground tabular-nums dark:bg-primary/15">
              <span className="size-1.5 animate-pulse rounded-full bg-current" />
              {runningCount} 运行中
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
          onClick={clearShellRuns}
        >
          <Trash2Icon className="size-3.5" />
          <span>清空</span>
        </Button>
      </div>

      {/* 多任务切换胶囊 */}
      {orderedRuns.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {orderedRuns.map((run) => {
            const isSelected = run.runId === activeRun.runId;
            return (
              <button
                key={run.runId}
                type="button"
                onClick={() => setActiveShellRunId(run.runId)}
                className={cn(
                  'inline-flex max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors',
                  isSelected
                    ? 'border-primary/45 bg-primary/10 text-accent-foreground dark:bg-primary/15'
                    : 'border-border/70 bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                <span
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    run.status === 'running' && 'animate-pulse bg-primary',
                    run.status === 'done' && 'bg-emerald-500',
                    run.status === 'failed' && 'bg-rose-500',
                    run.status === 'cancelled' && 'bg-amber-500',
                  )}
                />
                <span className="truncate">{run.command || run.runId}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Obsidian 终端表面 */}
      <div
        data-testid="terminal-surface"
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-zinc-800 bg-[#141414] text-zinc-100 shadow-sm"
      >
        {/* 终端顶部状态条 */}
        <div className="flex items-start justify-between gap-2 border-b border-zinc-800/90 bg-zinc-950/80 px-3 py-2">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 font-mono text-xs">
              <span className="select-none text-primary">$</span>
              <span className="truncate font-medium text-zinc-100" title={activeRun.command}>
                {activeRun.command || '(empty command)'}
              </span>
            </div>
            {activeRun.cwd && (
              <p className="truncate font-mono text-[10.5px] text-zinc-500" title={activeRun.cwd}>
                {activeRun.cwd}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {renderStatusBadge(activeRun)}
            {activeRun.durationMs !== null && (
              <span className="font-mono text-[10.5px] text-zinc-400 tabular-nums">
                {formatDurationMs(activeRun.durationMs)}
              </span>
            )}
            {activeRun.status === 'running' && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-6 gap-1 px-2 text-[11px]"
                disabled={cancellingId === activeRun.runId}
                onClick={() => void handleCancel(activeRun.runId)}
              >
                <SquareIcon className="size-2.5 fill-current" />
                <span>终止进程</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-6 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              onClick={handleCopyOutput}
              title="复制终端输出"
              aria-label="复制终端输出"
            >
              {copied ? <CheckIcon className="size-3 text-emerald-400" /> : <CopyIcon className="size-3" />}
            </Button>
          </div>
        </div>

        {/* 输出流区 */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            ref={outputRef}
            onScroll={handleOutputScroll}
            className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed"
          >
            {activeRun.output.length === 0 ? (
              <div className="text-zinc-500">
                {activeRun.status === 'running' ? '等待命令输出…' : '（无标准输出）'}
              </div>
            ) : (
              activeRun.output.map((ev, idx) => (
                <span
                  key={idx}
                  data-stream={ev.stream}
                  className={cn(
                    'whitespace-pre-wrap break-words',
                    ev.stream === 'stdout' && 'text-zinc-100',
                    ev.stream === 'stderr' && 'text-rose-400',
                    ev.stream === 'system' && 'text-sky-400/80 italic',
                  )}
                >
                  {ev.chunk}
                </span>
              ))
            )}
          </div>

          {showJumpBottom && (
            <button
              type="button"
              aria-label="滚动到终端底部"
              onClick={handleJumpBottom}
              className="claw-panel-enter claw-press absolute right-3 bottom-3 inline-flex cursor-pointer items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900/95 px-2.5 py-1 text-[11px] font-medium text-zinc-200 shadow-md transition-colors hover:border-primary/50 hover:text-white"
            >
              {activeRun.status === 'running' && (
                <span className="size-1.5 animate-pulse rounded-full bg-primary" />
              )}
              <ChevronDownIcon className="size-3.5" />
              <span>回到底部</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
