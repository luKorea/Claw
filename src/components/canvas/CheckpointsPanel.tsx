import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  CopyIcon,
  CheckIcon,
  FileDiffIcon,
  GitBranchIcon,
  HistoryIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from 'lucide-react';

import {
  formatRelativeTime,
  parseUnifiedDiff,
  splitFilePath,
} from '@/components/canvas/canvas-utils';
import { UnifiedDiffView } from '@/components/canvas/UnifiedDiffView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { getGitDiff } from '@/lib/workstation';
import { useChatStore } from '@/stores/chat';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { FileCheckpoint } from '@/types/workstation';

type DiffSubMode = 'checkpoints' | 'git';

interface CheckpointsPanelProps {
  initialMode?: DiffSubMode;
}

/**
 * 右侧画布 — 文件检查点 Diff 回滚与实时 Git Diff 面板
 */
export function CheckpointsPanel({ initialMode = 'checkpoints' }: CheckpointsPanelProps) {
  const currentConversationId = useConversationsStore((s) => s.currentId);
  const chatConversationId = useChatStore((s) => s.conversationId);
  const conversationId = currentConversationId ?? chatConversationId;
  const byConversation = useCheckpointsStore((s) => s.byConversation);
  const loading = useCheckpointsStore((s) => s.loading);
  const revertingId = useCheckpointsStore((s) => s.revertingId);
  const loadForConversation = useCheckpointsStore((s) => s.loadForConversation);
  const revertCheckpoint = useCheckpointsStore((s) => s.revertCheckpoint);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeContext = useWorkspacesStore((s) => s.activeContext);
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const [mode, setMode] = useState<DiffSubMode>(initialMode);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );
  const [gitDiff, setGitDiff] = useState<string>('');
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffError, setGitDiffError] = useState<string | null>(null);
  const [copiedGitDiff, setCopiedGitDiff] = useState(false);
  const [pendingRevertCp, setPendingRevertCp] = useState<FileCheckpoint | null>(null);
  const modeRefs = useRef<Record<DiffSubMode, HTMLButtonElement | null>>({
    checkpoints: null,
    git: null,
  });
  const [pillRect, setPillRect] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const hasLoadedConversation = conversationId !== null && conversationId in byConversation;
  useEffect(() => {
    if (conversationId && !hasLoadedConversation) {
      void loadForConversation(conversationId);
    }
  }, [conversationId, hasLoadedConversation, loadForConversation]);

  const checkpoints = useMemo(
    () => (conversationId ? (byConversation[conversationId] ?? []) : []),
    [conversationId, byConversation],
  );

  const loadWorkspaceGitDiff = useCallback(async () => {
    if (!activeWorkspace) {
      setGitDiff('');
      return;
    }
    setGitDiffLoading(true);
    setGitDiffError(null);
    try {
      const text = await getGitDiff(activeWorkspace.rootPath);
      setGitDiff(text);
    } catch (err) {
      setGitDiffError(err instanceof Error ? err.message : String(err));
    } finally {
      setGitDiffLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    if (mode === 'git') {
      void loadWorkspaceGitDiff();
    }
  }, [mode, loadWorkspaceGitDiff]);

  useEffect(() => {
    if (!copiedGitDiff) return;
    const timer = setTimeout(() => setCopiedGitDiff(false), 1500);
    return () => clearTimeout(timer);
  }, [copiedGitDiff]);

  const handleRevert = async (cp: FileCheckpoint) => {
    if (!conversationId || cp.reverted || revertingId === cp.id) return;
    setFeedback(null);
    try {
      const result = await revertCheckpoint(conversationId, cp.id);
      const { fileName } = splitFilePath(result.path || cp.filePath);
      setFeedback({
        kind: 'success',
        message: result.deletedNewFile
          ? `已回滚 ${fileName}：新建文件已移除`
          : `已回滚 ${fileName}：文件已恢复至修改前快照`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: `回滚失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleCopyGitDiff = async () => {
    if (!gitDiff) return;
    try {
      await navigator.clipboard.writeText(gitDiff);
      setCopiedGitDiff(true);
    } catch {
      // ignore
    }
  };

  const activeCount = checkpoints.filter((c) => !c.reverted).length;

  useLayoutEffect(() => {
    const activeBtn = modeRefs.current[mode];
    if (!activeBtn) return;
    const nextWidth = activeBtn.offsetWidth;
    const nextLeft = activeBtn.offsetLeft;
    const nextReady = nextWidth > 0;
    setPillRect((prev) =>
      prev.left === nextLeft && prev.width === nextWidth && prev.ready === nextReady
        ? prev
        : { left: nextLeft, width: nextWidth, ready: nextReady },
    );
  }, [mode, checkpoints.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
      {/* 二级模式切换：文件快照 Checkpoints ↔ 实时 Git Diff */}
      <div className="flex items-center justify-between gap-2">
        <div
          className="relative inline-flex items-center rounded-md border bg-muted/60 p-0.5"
          role="group"
          aria-label="Diff 视图模式"
        >
          {pillRect.ready && (
            <span
              aria-hidden="true"
              style={{
                transform: `translate3d(${pillRect.left}px, 0, 0)`,
                width: `${pillRect.width}px`,
              }}
              className="pointer-events-none absolute inset-y-0.5 left-0 rounded bg-background shadow-2xs transition-[transform,width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]"
            />
          )}
          <button
            ref={(el) => {
              modeRefs.current.checkpoints = el;
            }}
            type="button"
            onClick={() => setMode('checkpoints')}
            className={cn(
              'claw-press relative z-10 inline-flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors duration-180',
              mode === 'checkpoints'
                ? cn('text-accent-foreground', !pillRect.ready && 'bg-background shadow-2xs')
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <HistoryIcon className="size-3.5" />
            <span>变更快照</span>
            <span className="rounded bg-muted px-1 font-mono text-[10.5px] tabular-nums">
              {checkpoints.length}
            </span>
          </button>
          <button
            ref={(el) => {
              modeRefs.current.git = el;
            }}
            type="button"
            onClick={() => setMode('git')}
            className={cn(
              'claw-press relative z-10 inline-flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors duration-180',
              mode === 'git'
                ? cn('text-accent-foreground', !pillRect.ready && 'bg-background shadow-2xs')
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <GitBranchIcon className="size-3.5" />
            <span>Git Diff</span>
          </button>
        </div>

        {mode === 'checkpoints' ? (
          <span className="claw-panel-enter text-[11px] text-muted-foreground tabular-nums">
            可回滚 {activeCount} 项
          </span>
        ) : (
          <div className="claw-panel-enter flex items-center gap-1">
            {gitDiff && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="claw-press h-7 gap-1 px-2 text-xs"
                onClick={handleCopyGitDiff}
              >
                {copiedGitDiff ? (
                  <CheckIcon className="size-3.5 text-emerald-500" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                <span>{copiedGitDiff ? '已复制' : '复制'}</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="claw-press size-7"
              onClick={() => void loadWorkspaceGitDiff()}
              disabled={gitDiffLoading}
              aria-label="刷新 Git Diff"
            >
              <RefreshCwIcon className={cn('size-3.5', gitDiffLoading && 'animate-spin')} />
            </Button>
          </div>
        )}
      </div>

      {/* 回滚确认反馈条 */}
      {feedback && (
        <div
          role="status"
          className={cn(
            'claw-panel-enter flex items-center gap-2 rounded-lg border px-3 py-2 text-xs',
            feedback.kind === 'success'
              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
              : 'border-destructive/35 bg-destructive/10 text-destructive',
          )}
        >
          {feedback.kind === 'success' ? (
            <CheckCircle2Icon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <AlertCircleIcon className="size-4 shrink-0" />
          )}
          <span className="min-w-0 flex-1">{feedback.message}</span>
        </div>
      )}

      {/* 内容区 */}
      {mode === 'checkpoints' ? (
        <div
          key="checkpoints"
          className="claw-panel-enter min-h-0 flex-1 space-y-3 overflow-auto pr-0.5"
        >
          {loading && checkpoints.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
              <Spinner size="sm" />
              <span>正在加载文件快照…</span>
            </div>
          ) : checkpoints.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center">
              <div className="flex size-10 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground">
                <FileDiffIcon className="size-4" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">当前会话暂无文件改动快照</p>
                <p className="max-w-[260px] text-xs leading-relaxed text-muted-foreground">
                  当 Agent 通过{' '}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">edit_file</code>{' '}
                  修改本地代码时，会自动记录 Unified Diff 与回滚点。
                </p>
              </div>
            </div>
          ) : (
            checkpoints.map((cp) => {
              const { fileName, dirPath } = splitFilePath(cp.filePath);
              const stats = parseUnifiedDiff(cp.diffText);
              const isReverting = revertingId === cp.id;

              return (
                <div
                  key={cp.id}
                  data-testid={`checkpoint-card-${cp.id}`}
                  className={cn(
                    'space-y-2 rounded-lg border bg-card p-2.5 transition-colors',
                    cp.reverted && 'border-border/60 opacity-85',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-mono text-xs font-semibold text-foreground">
                          {fileName}
                        </span>
                        <Badge
                          variant="outline"
                          className="shrink-0 px-1.5 py-0 text-[10px] text-muted-foreground"
                        >
                          {cp.existedBefore ? '修改' : '新建'}
                        </Badge>
                        {cp.reverted ? (
                          <Badge
                            variant="secondary"
                            className="shrink-0 bg-emerald-500/15 px-1.5 py-0 text-[10px] text-emerald-700 dark:text-emerald-300"
                          >
                            已回滚
                          </Badge>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] tabular-nums">
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{stats.additions}
                            </span>
                            <span className="text-rose-600 dark:text-rose-400">
                              -{stats.deletions}
                            </span>
                          </span>
                        )}
                      </div>
                      <div
                        className="mt-0.5 flex min-w-0 items-center gap-1 text-[10.5px] text-muted-foreground"
                        title={cp.filePath}
                      >
                        {dirPath && (
                          <>
                            <span className="min-w-0 flex-1 truncate font-mono">
                              {dirPath}
                            </span>
                            <span aria-hidden="true" className="shrink-0">
                              ·
                            </span>
                          </>
                        )}
                        <span className="shrink-0 whitespace-nowrap">
                          {formatRelativeTime(cp.createdAt)}
                        </span>
                      </div>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant={cp.reverted ? 'outline' : 'secondary'}
                      disabled={cp.reverted || isReverting}
                      onClick={() => setPendingRevertCp(cp)}
                      className={cn(
                        'claw-press h-7 shrink-0 gap-1 px-2.5 text-xs transition-colors duration-180',
                        !cp.reverted &&
                          'border border-primary/30 bg-primary/10 text-accent-foreground hover:bg-primary/15 dark:bg-primary/15 dark:hover:bg-primary/20',
                      )}
                    >
                      {isReverting ? (
                        <Spinner size="sm" />
                      ) : (
                        <RotateCcwIcon className="size-3.5" />
                      )}
                      <span>{cp.reverted ? '已回滚' : '回滚此改动'}</span>
                    </Button>
                  </div>

                  <UnifiedDiffView diffText={cp.diffText} maxHeightClass="max-h-[240px]" />
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div key="git" className="claw-panel-enter flex min-h-0 flex-1 flex-col gap-2">
          {!activeWorkspace ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
              请先在左侧边栏选择工作区以查看实时 Git Diff
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between rounded-md border bg-muted/40 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <span className="truncate font-mono">{activeWorkspace.rootPath}</span>
                {activeContext?.gitStatus.branch && (
                  <span className="shrink-0 font-mono text-foreground">
                    {activeContext.gitStatus.branch}
                  </span>
                )}
              </div>

              {gitDiffLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                  <Spinner size="sm" />
                  <span>正在读取 Git Diff…</span>
                </div>
              ) : gitDiffError ? (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                  无法获取 Git Diff：{gitDiffError}
                </div>
              ) : !gitDiff.trim() ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-xs text-muted-foreground">
                  当前工作区没有未提交的 Git 变更
                </div>
              ) : (
                <UnifiedDiffView
                  diffText={gitDiff}
                  className="flex-1"
                  maxHeightClass="max-h-none"
                />
              )}
            </>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingRevertCp)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingRevertCp(null);
        }}
        title={`回滚文件「${pendingRevertCp ? splitFilePath(pendingRevertCp.filePath).fileName : ''}」`}
        description={
          pendingRevertCp?.existedBefore
            ? `将用修改前的快照覆写磁盘文件（${pendingRevertCp.filePath}），此操作会覆盖后续未提交的本地修改。`
            : `将删除本次由 Agent 新建的文件（${pendingRevertCp?.filePath ?? ''}），此操作不可撤销。`
        }
        confirmText="确认回滚"
        destructive
        onConfirm={async () => {
          if (!pendingRevertCp) return;
          const target = pendingRevertCp;
          setPendingRevertCp(null);
          await handleRevert(target);
        }}
      />
    </div>
  );
}
