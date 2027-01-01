import { useEffect, useState } from 'react';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  FileDiffIcon,
  GitBranchIcon,
  GitMergeIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from 'lucide-react';

import type { MissionNode } from '@/lib/agi/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useSuperbrainStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface WorktreeDiffPanelProps {
  missionId: string;
  nodes: readonly MissionNode[];
  defaultRepoRoot?: string;
}

/**
 * Pillar 5: Swarm Isolated Git Worktree Sandbox Panel
 *
 * - 为指定任务节点在 `<repoRoot>/.claw-worktrees/` 下创建独立隔离分支工作树
 * - 查看变更文件统计与 Unified Diff
 * - 支持一键合入与清理回收
 */
export function WorktreeDiffPanel({
  missionId,
  nodes,
  defaultRepoRoot = '.',
}: WorktreeDiffPanelProps) {
  const { t } = useI18n();

  const loading = useSuperbrainStore((s) => s.loading);
  const error = useSuperbrainStore((s) => s.error);
  const worktrees = useSuperbrainStore((s) => s.worktrees);
  const activeDiff = useSuperbrainStore((s) => s.activeDiff);
  const lastMergeResult = useSuperbrainStore((s) => s.lastMergeResult);

  const loadWorktrees = useSuperbrainStore((s) => s.loadWorktrees);
  const createWorktree = useSuperbrainStore((s) => s.createWorktree);
  const inspectWorktreeDiff = useSuperbrainStore((s) => s.inspectWorktreeDiff);
  const mergeWorktree = useSuperbrainStore((s) => s.mergeWorktree);
  const cleanupWorktree = useSuperbrainStore((s) => s.cleanupWorktree);

  const defaultNodeId =
    nodes.find((n) => n.role === 'coder')?.id ?? nodes[0]?.id ?? 'node_coder';
  const [selectedNodeId, setSelectedNodeId] = useState(defaultNodeId);
  const [repoRoot, setRepoRoot] = useState(defaultRepoRoot);
  const [branchDraft, setBranchDraft] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setSelectedNodeId(defaultNodeId);
  }, [defaultNodeId]);

  useEffect(() => {
    void loadWorktrees(missionId);
  }, [missionId, loadWorktrees]);

  const handleCreate = async () => {
    if (!selectedNodeId || creating) return;
    setCreating(true);
    try {
      const created = await createWorktree({
        missionId,
        nodeId: selectedNodeId,
        repoRoot: repoRoot.trim() || '.',
        branchName: branchDraft.trim() || undefined,
      });
      setBranchDraft('');
      await inspectWorktreeDiff(created.id);
    } finally {
      setCreating(false);
    }
  };

  const handleMergeAndCleanup = async (worktreeId: string) => {
    const res = await mergeWorktree(
      worktreeId,
      `feat(swarm): merge isolated worktree ${worktreeId}`,
    );
    if (res.merged) {
      await cleanupWorktree(worktreeId);
    }
  };

  return (
    <div data-testid="worktree-diff-panel" className="space-y-4">
      {/* Header & Create Form */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <GitBranchIcon className="size-4 text-primary" />
              <h3 className="text-sm font-semibold">{t('worktree.title')}</h3>
              <Badge variant="secondary" className="text-[10px] tabular-nums">
                {worktrees.length}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {t('worktree.subtitle')}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void loadWorktrees(missionId)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <RefreshCwIcon className={cn('size-3', loading && 'animate-spin')} />
            刷新
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="选择任务节点"
            value={selectedNodeId}
            onChange={(e) => setSelectedNodeId(e.target.value)}
            className="h-8 min-w-[160px] rounded-md border border-border bg-background px-2 text-xs"
          >
            {nodes.length === 0 ? (
              <option value="node_coder">node_coder</option>
            ) : (
              nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  [{node.role}] {node.title}
                </option>
              ))
            )}
          </select>

          <Input
            aria-label="Git 仓库根目录"
            value={repoRoot}
            onChange={(e) => setRepoRoot(e.target.value)}
            placeholder="仓库根目录路径（默认当前工作区）"
            className="h-8 min-w-[180px] flex-1 font-mono text-xs"
          />

          <Input
            aria-label="可选分支名"
            value={branchDraft}
            onChange={(e) => setBranchDraft(e.target.value)}
            placeholder="分支名（可选，自动生成）"
            className="h-8 w-44 font-mono text-xs"
          />

          <Button
            type="button"
            size="sm"
            data-testid="worktree-create-btn"
            disabled={creating}
            onClick={() => void handleCreate()}
            className="h-8 gap-1.5 px-3 text-xs"
          >
            <PlusIcon className="size-3.5" />
            {t('worktree.create')}
          </Button>
        </div>

        {error && (
          <div className="rounded-md border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {lastMergeResult && (
          <div
            data-testid="worktree-merge-result"
            className={cn(
              'flex items-center gap-2 rounded-md border px-3 py-2 text-xs',
              lastMergeResult.merged
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-300',
            )}
          >
            {lastMergeResult.merged ? (
              <CheckCircle2Icon className="size-3.5 shrink-0" />
            ) : (
              <AlertTriangleIcon className="size-3.5 shrink-0" />
            )}
            <span>{lastMergeResult.message}</span>
            {lastMergeResult.commitHash && (
              <code className="ml-auto font-mono text-[10.5px]">
                {lastMergeResult.commitHash}
              </code>
            )}
          </div>
        )}
      </section>

      {/* Worktrees List + Diff Split */}
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="space-y-2.5 xl:col-span-5">
          {worktrees.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-card/50 px-4 py-8 text-center text-xs text-muted-foreground">
              暂无隔离 Worktree 沙箱，点击「{t('worktree.create')}」为编码节点分配独立分支。
            </div>
          ) : (
            worktrees.map((wt) => {
              const isSelected = activeDiff?.worktreeId === wt.id;
              return (
                <div
                  key={wt.id}
                  data-testid={`worktree-card-${wt.id}`}
                  className={cn(
                    'space-y-2.5 rounded-xl border bg-card p-3.5 shadow-2xs transition-colors',
                    isSelected
                      ? 'border-primary/45 ring-1 ring-primary/20'
                      : 'border-border',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <GitBranchIcon className="size-3.5 shrink-0 text-primary" />
                        <span className="truncate font-mono text-xs font-semibold">
                          {wt.branchName}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                        {wt.worktreePath}
                      </div>
                    </div>
                    <Badge
                      variant={
                        wt.status === 'merged'
                          ? 'secondary'
                          : wt.status === 'conflict'
                            ? 'destructive'
                            : 'outline'
                      }
                      className="shrink-0 text-[10px] uppercase"
                    >
                      {wt.status}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`worktree-diff-btn-${wt.id}`}
                      onClick={() => void inspectWorktreeDiff(wt.id)}
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      <FileDiffIcon className="size-3" />
                      {t('worktree.inspectDiff')}
                    </Button>

                    {wt.status === 'active' && (
                      <Button
                        type="button"
                        size="sm"
                        data-testid={`worktree-merge-btn-${wt.id}`}
                        onClick={() => void handleMergeAndCleanup(wt.id)}
                        className="h-7 gap-1 px-2 text-xs"
                      >
                        <GitMergeIcon className="size-3" />
                        {t('worktree.mergeAndCleanup')}
                      </Button>
                    )}

                    {wt.status !== 'cleaned' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void cleanupWorktree(wt.id)}
                        className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3" />
                        {t('worktree.cleanup')}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Unified Diff Viewer */}
        <div
          data-testid="worktree-diff-viewer"
          className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs xl:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <FileDiffIcon className="size-4 text-primary" />
              <h4 className="text-xs font-semibold">
                Unified Diff 审阅
                {activeDiff ? ` · ${activeDiff.branchName}` : ''}
              </h4>
            </div>
            {activeDiff?.hasConflicts && (
              <Badge variant="destructive" className="text-[10px]">
                检测到合并冲突
              </Badge>
            )}
          </div>

          {!activeDiff ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              点击左侧任意沙箱卡片的「{t('worktree.inspectDiff')}」审阅文件变更。
            </div>
          ) : (
            <div className="space-y-3">
              {activeDiff.changedFiles.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeDiff.changedFiles.map((file) => (
                    <span
                      key={file.path}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-subtle px-2 py-0.5 font-mono text-[10.5px]"
                    >
                      <span>{file.path}</span>
                      <span className="text-emerald-600 dark:text-emerald-400">
                        +{file.additions}
                      </span>
                      <span className="text-rose-600 dark:text-rose-400">
                        -{file.deletions}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed">
                {activeDiff.diffText.split('\n').map((line, idx) => (
                  <div
                    key={`${idx}-${line.slice(0, 12)}`}
                    className={cn(
                      'whitespace-pre-wrap break-all px-1',
                      line.startsWith('+') &&
                        !line.startsWith('+++') &&
                        'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
                      line.startsWith('-') &&
                        !line.startsWith('---') &&
                        'bg-rose-500/12 text-rose-700 dark:text-rose-300',
                      line.startsWith('@@') &&
                        'text-sky-600 dark:text-sky-400',
                    )}
                  >
                    {line || ' '}
                  </div>
                ))}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
