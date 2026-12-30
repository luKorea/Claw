import { useState } from 'react';
import {
  CheckIcon,
  ChevronDownIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  KeyboardIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from 'lucide-react';

import { useWorkspacesStore } from '@/stores/workspaces';
import { pickLocalDirectory } from '@/lib/local-picker';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

function basenameOfPath(rawPath: string): string {
  const normalized = rawPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized || 'workspace';
}

/**
 * 紧凑型工作区切换器：位于侧栏顶部单行工具栏，点击直接调起系统本地目录选择器绑定目录，
 * 并自动展示已激活的规则文件与 Git 分支状态。
 */
export function WorkspaceSwitcher() {
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeContext = useWorkspacesStore((s) => s.activeContext);
  const setActiveWorkspace = useWorkspacesStore((s) => s.setActiveWorkspace);
  const createWorkspace = useWorkspacesStore((s) => s.createWorkspace);
  const deleteWorkspace = useWorkspacesStore((s) => s.deleteWorkspace);

  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [showManualInput, setShowManualInput] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const [wsName, setWsName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDeleteWs, setPendingDeleteWs] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const activeWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const hasMatchingContext =
    Boolean(activeWorkspace && activeContext) &&
    activeContext?.workspace.id === activeWorkspace?.id;
  const rulesFiles = hasMatchingContext ? (activeContext?.rulesFiles ?? []) : [];
  const hasRulesActive = rulesFiles.length > 0;
  const gitBranch =
    hasMatchingContext && activeContext?.gitStatus.isRepo
      ? activeContext.gitStatus.branch
      : null;

  const handlePickLocalFolder = async () => {
    setFormError(null);
    setPicking(true);
    try {
      const picked = await pickLocalDirectory('选择本地工作区目录');
      if (!picked) {
        return;
      }
      if (picked.files.length > 0) {
        const { registerBrowserWorkspaceFiles } = await import('@/lib/browser-fallback');
        registerBrowserWorkspaceFiles(picked.rootPath, picked.files);
      }
      setSubmitting(true);
      await createWorkspace({
        name: picked.name,
        rootPath: picked.rootPath,
        approvalMode: 'ask',
      });
      setShowManualInput(false);
      setOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setPicking(false);
      setSubmitting(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPath = folderPath.trim();
    if (!trimmedPath) {
      setFormError('请输入本地工作区目录路径');
      return;
    }
    const resolvedName = wsName.trim() || basenameOfPath(trimmedPath);
    setSubmitting(true);
    setFormError(null);
    try {
      await createWorkspace({
        name: resolvedName,
        rootPath: trimmedPath,
        approvalMode: 'ask',
      });
      setFolderPath('');
      setWsName('');
      setShowManualInput(false);
      setOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const busy = picking || submitting;

  return (
    <>
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setShowManualInput(false);
          setFormError(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="workspace-switcher"
          title={
            activeWorkspace
              ? `${activeWorkspace.name} · ${activeWorkspace.rootPath}${gitBranch ? ` (${gitBranch})` : ''}`
              : '选择本地工作区目录'
          }
          className={cn(
            'group flex h-8 min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden rounded-lg px-2 text-left transition-colors cursor-pointer',
            'hover:bg-background/80 dark:hover:bg-white/[0.06]',
          )}
        >
          <span
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded-md',
              activeWorkspace
                ? 'bg-primary/12 text-accent-foreground dark:bg-primary/18'
                : 'text-muted-foreground',
            )}
          >
            {activeWorkspace ? (
              <FolderGit2Icon className="size-3.5" />
            ) : (
              <FolderOpenIcon className="size-3.5" />
            )}
          </span>

          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold tracking-tight text-foreground">
            {activeWorkspace ? activeWorkspace.name : '选择工作区'}
          </span>

          {gitBranch && (
            <span className="hidden max-w-16 shrink-0 truncate rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
              {gitBranch}
            </span>
          )}

          {hasRulesActive && (
            <span
              data-testid="workspace-rules-dot"
              title={`已加载 ${rulesFiles.map((r) => r.name).join(', ')}`}
              aria-label={`已加载 ${rulesFiles.map((r) => r.name).join(', ')}`}
              className="size-2 shrink-0 rounded-full bg-emerald-500 ring-2 ring-emerald-500/20"
            />
          )}

          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-[252px] p-2">
        <div className="mb-2 space-y-1.5 px-1">
          <div className="flex items-center justify-between gap-2">
            <span className="shrink-0 text-xs font-semibold whitespace-nowrap text-foreground">
              工作区
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-6 shrink-0 gap-1 px-2 text-[11px] whitespace-nowrap text-accent-foreground hover:bg-primary/12"
              disabled={busy}
              onClick={() => void handlePickLocalFolder()}
            >
              {busy ? <Spinner className="size-3" /> : <FolderPlusIcon className="size-3.5" />}
              选择本地目录
            </Button>
          </div>
          {(hasRulesActive || gitBranch) && (
            <div className="flex flex-wrap items-center gap-1">
              {hasRulesActive && (
                <span
                  data-testid="workspace-rules-badge"
                  title={`已注入规则：${rulesFiles.map((r) => r.name).join(', ')}`}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
                >
                  <ShieldCheckIcon className="size-2.5 shrink-0" />
                  <span>{rulesFiles[0]?.name ?? 'AGENTS.md'}</span>
                </span>
              )}
              {gitBranch && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/12 px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30">
                  <GitBranchIcon className="size-2.5 shrink-0" />
                  <span className="max-w-28 truncate">{gitBranch}</span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {workspaces.map((ws) => {
            const isActive = ws.id === activeWorkspaceId;
            return (
              <div
                key={ws.id}
                className={cn(
                  'group/ws flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors',
                  isActive
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-muted/70',
                )}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col items-start text-left cursor-pointer"
                  onClick={() => {
                    void setActiveWorkspace(ws.id);
                    setOpen(false);
                  }}
                >
                  <span className="w-full truncate font-medium">{ws.name}</span>
                  <span className="w-full truncate font-mono text-[10px] text-muted-foreground">
                    {ws.rootPath}
                  </span>
                </button>
                {isActive && <CheckIcon className="size-3.5 shrink-0 text-primary" />}
                <button
                  type="button"
                  aria-label={`删除工作区 ${ws.name}`}
                  className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover/ws:opacity-100 focus-visible:opacity-100 cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingDeleteWs({ id: ws.id, name: ws.name });
                  }}
                >
                  <Trash2Icon className="size-3" />
                </button>
              </div>
            );
          })}

          {workspaces.length === 0 && (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border/80 bg-muted/25 px-3 py-5 text-center">
              <p className="text-xs text-muted-foreground">
                尚未绑定本地项目目录
              </p>
              <Button
                type="button"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                disabled={busy}
                onClick={() => void handlePickLocalFolder()}
              >
                {busy ? <Spinner className="size-3" /> : <FolderOpenIcon className="size-3.5" />}
                从本机选择文件夹…
              </Button>
            </div>
          )}

          {activeWorkspace && (
            <button
              type="button"
              className="mt-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/70 hover:text-foreground cursor-pointer"
              onClick={() => {
                void setActiveWorkspace(null);
                setOpen(false);
              }}
            >
              切换到无工作区模式
            </button>
          )}
        </div>

        {formError && !showManualInput && (
          <p className="mt-2 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
            {formError}
          </p>
        )}

        {/* Quiet secondary footer: Native picker first, optional manual path toggle */}
        <div className="mt-2 border-t pt-2">
          {!showManualInput ? (
            <div className="flex items-center justify-between gap-2 px-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePickLocalFolder()}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap text-accent-foreground hover:underline cursor-pointer"
              >
                <FolderOpenIcon className="size-3.5 shrink-0" />
                浏览本机文件夹…
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowManualInput(true);
                  setFormError(null);
                }}
                className="inline-flex shrink-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
              >
                <KeyboardIcon className="size-3 shrink-0" />
                手动输入路径
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleCreateSubmit(e)}
              className="space-y-2"
            >
              <Input
                value={folderPath}
                onChange={(e) => setFolderPath(e.target.value)}
                placeholder="输入目录路径（如 /Users/dev/project）"
                className="h-8 font-mono text-xs"
                autoFocus
              />
              <Input
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                placeholder="工作区名称（可选，默认取目录名）"
                className="h-8 text-xs"
              />
              {formError && (
                <p className="text-[11px] text-destructive">{formError}</p>
              )}
              <div className="flex justify-end gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setShowManualInput(false);
                    setFormError(null);
                  }}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={submitting}
                >
                  绑定并切换
                </Button>
              </div>
            </form>
          )}
        </div>
      </PopoverContent>
    </Popover>

    <ConfirmDialog
      open={Boolean(pendingDeleteWs)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setPendingDeleteWs(null);
      }}
      title={`移除工作区「${pendingDeleteWs?.name ?? ''}」`}
      description="仅从 Claw 列表中解绑该工作区，不会删除本地磁盘上的任何文件。"
      confirmText="移除"
      destructive
      onConfirm={async () => {
        if (!pendingDeleteWs) return;
        await deleteWorkspace(pendingDeleteWs.id);
        setPendingDeleteWs(null);
      }}
    />
    </>
  );
}
