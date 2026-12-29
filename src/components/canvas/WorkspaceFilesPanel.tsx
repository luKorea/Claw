import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSignIcon,
  CheckIcon,
  ChevronRightIcon,
  FileCode2Icon,
  FileIcon,
  FileImageIcon,
  FileJsonIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  XIcon,
} from 'lucide-react';

import {
  buildSafeShikiLineFragments,
  countTreeFiles,
  filterFileTree,
  formatBytes,
  inferCodeLanguageFromFilename,
} from '@/components/canvas/canvas-utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { highlightCodeToHtml } from '@/lib/shiki-highlighter';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { cn } from '@/lib/utils';
import { extractAttachmentText } from '@/lib/workstation';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { FileTreeNode } from '@/types/workstation';

function FilePreviewCodeLine({
  fragment,
  fallback,
}: {
  fragment: DocumentFragment | null;
  fallback: string;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !fragment) return;
    el.replaceChildren(fragment.cloneNode(true));
  }, [fragment]);

  return (
    <span
      ref={ref}
      className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground/90"
    >
      {fragment ? null : fallback || ' '}
    </span>
  );
}

function renderFileIcon(node: FileTreeNode, expanded: boolean) {
  if (node.isDir) {
    return expanded ? (
      <FolderOpenIcon className="size-3.5 shrink-0 text-primary" />
    ) : (
      <FolderIcon className="size-3.5 shrink-0 text-amber-500/90" />
    );
  }
  const lower = node.name.toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return <FileJsonIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />;
  }
  if (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.jsx') ||
    lower.endsWith('.rs') ||
    lower.endsWith('.py') ||
    lower.endsWith('.css') ||
    lower.endsWith('.html')
  ) {
    return <FileCode2Icon className="size-3.5 shrink-0 text-primary" />;
  }
  if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.svg') || lower.endsWith('.webp')) {
    return <FileImageIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />;
  }
  if (lower.endsWith('.md') || lower.endsWith('.txt')) {
    return <FileTextIcon className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />;
  }
  return <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

interface TreeRowProps {
  node: FileTreeNode;
  depth: number;
  expandedDirs: ReadonlySet<string>;
  selectedPath: string | null;
  gitStatusMap: ReadonlyMap<string, string>;
  onToggleDir: (path: string) => void;
  onSelectFile: (node: FileTreeNode) => void;
}

function FileTreeRow({
  node,
  depth,
  expandedDirs,
  selectedPath,
  gitStatusMap,
  onToggleDir,
  onSelectFile,
}: TreeRowProps) {
  const expanded = node.isDir && expandedDirs.has(node.path);
  const isSelected = !node.isDir && selectedPath === node.path;
  const gitMark = gitStatusMap.get(node.relativePath);

  return (
    <div>
      <button
        type="button"
        onClick={() => (node.isDir ? onToggleDir(node.path) : onSelectFile(node))}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        className={cn(
          'claw-press flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-colors duration-150',
          isSelected
            ? 'bg-primary/10 font-medium text-accent-foreground dark:bg-primary/15'
            : 'text-foreground/90 hover:bg-muted/70',
        )}
      >
        {node.isDir ? (
          <ChevronRightIcon
            className={cn(
              'size-3 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
              expanded && 'rotate-90 text-foreground/80',
            )}
          />
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {renderFileIcon(node, expanded)}
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        {gitMark && (
          <span
            className={cn(
              'shrink-0 rounded px-1 font-mono text-[10px] font-semibold',
              gitMark === 'A' || gitMark === '?'
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : gitMark === 'D'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
            )}
          >
            {gitMark}
          </span>
        )}
        {!node.isDir && (
          <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular-nums">
            {formatBytes(node.size)}
          </span>
        )}
      </button>

      {node.isDir && expanded && node.children && node.children.length > 0 && (
        <div className="claw-panel-enter">
          {node.children.map((child) => (
            <FileTreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expandedDirs={expandedDirs}
              selectedPath={selectedPath}
              gitStatusMap={gitStatusMap}
              onToggleDir={onToggleDir}
              onSelectFile={onSelectFile}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function findFileNodeAndAncestors(
  nodes: readonly FileTreeNode[],
  targetPath: string,
  ancestors: string[] = [],
): { node: FileTreeNode; ancestors: string[] } | null {
  for (const node of nodes) {
    if (!node.isDir && node.path === targetPath) {
      return { node, ancestors };
    }
    if (node.isDir && node.children && node.children.length > 0) {
      const found = findFileNodeAndAncestors(node.children, targetPath, [
        ...ancestors,
        node.path,
      ]);
      if (found) return found;
    }
  }
  return null;
}

export interface WorkspaceFilesPanelProps {
  /** 由 WorkbenchCanvas 提升保持的当前工作区已选文件与缓存内容，切换标签后再切回时不丢失预览 */
  persistedSelection?: { path: string; content: string } | null;
  onSelectionChange?: (next: { path: string; content: string } | null) => void;
}

/**
 * 右侧画布 — 工作区文件树与实时文件预览面板
 */
export function WorkspaceFilesPanel({
  persistedSelection = null,
  onSelectionChange,
}: WorkspaceFilesPanelProps) {
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeContext = useWorkspacesStore((s) => s.activeContext);
  const fileTree = useWorkspacesStore((s) => s.fileTree);
  const contextLoading = useWorkspacesStore((s) => s.contextLoading);
  const refreshActiveContext = useWorkspacesStore((s) => s.refreshActiveContext);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const [filterQuery, setFilterQuery] = useState('');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set());
  const [selectedFile, setSelectedFile] = useState<FileTreeNode | null>(() => {
    if (!persistedSelection?.path) return null;
    return findFileNodeAndAncestors(fileTree, persistedSelection.path)?.node ?? null;
  });
  const [previewContent, setPreviewContent] = useState<string>(
    () => persistedSelection?.content ?? '',
  );
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);
  const [insertedMention, setInsertedMention] = useState(false);
  const restoredPathRef = useRef<string | null>(
    persistedSelection?.path && persistedSelection.content ? persistedSelection.path : null,
  );

  const theme = useSettingsStore((s) => s.theme);
  const [domDark, setDomDark] = useState<boolean>(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false,
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const root = document.documentElement;
    const sync = () => setDomDark(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const shikiTheme: 'light' | 'dark' =
    theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : domDark ? 'dark' : 'light';

  useEffect(() => {
    let cancelled = false;
    if (!selectedFile || !previewContent) {
      setHighlightedHtml(null);
      return;
    }
    const lang = inferCodeLanguageFromFilename(selectedFile.name);
    void highlightCodeToHtml(previewContent, lang, shikiTheme)
      .then((html) => {
        if (!cancelled) setHighlightedHtml(html);
      })
      .catch(() => {
        if (!cancelled) setHighlightedHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewContent, selectedFile, shikiTheme]);

  const highlightedFragments = useMemo(
    () => (highlightedHtml ? buildSafeShikiLineFragments(highlightedHtml) : null),
    [highlightedHtml],
  );

  useEffect(() => {
    if (activeWorkspaceId && !activeContext && !contextLoading) {
      void refreshActiveContext();
    }
  }, [activeWorkspaceId, activeContext, contextLoading, refreshActiveContext]);

  // 默认展开第一层目录；若存在从画布保留下来的已选文件，自动恢复选中与祖先目录展开态
  useEffect(() => {
    const topDirs = fileTree.filter((n) => n.isDir).map((n) => n.path);
    const persistedMatch = persistedSelection?.path
      ? findFileNodeAndAncestors(fileTree, persistedSelection.path)
      : null;

    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.size === 0) {
        for (const dir of topDirs) next.add(dir);
      }
      if (persistedMatch) {
        for (const ancestor of persistedMatch.ancestors) next.add(ancestor);
      }
      return next.size === prev.size ? prev : next;
    });

    if (!persistedSelection?.path) {
      if (onSelectionChange && restoredPathRef.current !== null) {
        restoredPathRef.current = null;
        setSelectedFile(null);
        setPreviewContent('');
      }
      return;
    }

    if (persistedMatch && selectedFile?.path !== persistedMatch.node.path) {
      setSelectedFile(persistedMatch.node);
      if (persistedSelection.content) {
        setPreviewContent(persistedSelection.content);
        restoredPathRef.current = persistedMatch.node.path;
      } else if (restoredPathRef.current !== persistedMatch.node.path) {
        restoredPathRef.current = persistedMatch.node.path;
        let cancelled = false;
        setPreviewLoading(true);
        setPreviewError(null);
        void tauriInvoke<{ path: string; content: string; size: number }>('read_text_file', {
          path: persistedMatch.node.path,
          maxBytes: 128_000,
        })
          .then((result) => {
            if (cancelled) return;
            setPreviewContent(result.content);
            onSelectionChange?.({ path: persistedMatch.node.path, content: result.content });
          })
          .catch(() => {
            if (!cancelled) setPreviewContent('');
          })
          .finally(() => {
            if (!cancelled) setPreviewLoading(false);
          });
        return () => {
          cancelled = true;
        };
      }
    }
    return undefined;
  }, [fileTree, onSelectionChange, persistedSelection, selectedFile]);

  useEffect(() => {
    if (!insertedMention) return;
    const timer = setTimeout(() => setInsertedMention(false), 1800);
    return () => clearTimeout(timer);
  }, [insertedMention]);

  const gitStatusMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of activeContext?.gitStatus.entries ?? []) {
      map.set(entry.path, entry.status);
    }
    return map;
  }, [activeContext]);

  const filteredTree = useMemo(
    () => filterFileTree(fileTree, filterQuery),
    [fileTree, filterQuery],
  );

  const effectiveExpandedDirs = useMemo(() => {
    if (!filterQuery.trim()) return expandedDirs;
    const allDirs = new Set<string>();
    const collect = (nodes: readonly FileTreeNode[]) => {
      for (const n of nodes) {
        if (n.isDir) {
          allDirs.add(n.path);
          collect(n.children ?? []);
        }
      }
    };
    collect(filteredTree);
    return allDirs;
  }, [expandedDirs, filterQuery, filteredTree]);

  const totalFiles = useMemo(() => countTreeFiles(fileTree), [fileTree]);

  const handleToggleDir = (path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleSelectFile = async (node: FileTreeNode) => {
    setSelectedFile(node);
    restoredPathRef.current = node.path;
    setPreviewLoading(true);
    setPreviewError(null);
    setInsertedMention(false);
    onSelectionChange?.({ path: node.path, content: '' });

    try {
      const result = await tauriInvoke<{ path: string; content: string; size: number }>(
        'read_text_file',
        { path: node.path, maxBytes: 128_000 },
      );
      setPreviewContent(result.content);
      onSelectionChange?.({ path: node.path, content: result.content });
    } catch {
      try {
        const extracted = await extractAttachmentText(node.path);
        setPreviewContent(extracted.extractedText);
        onSelectionChange?.({ path: node.path, content: extracted.extractedText });
      } catch (fallbackErr) {
        setPreviewContent('');
        setPreviewError(
          fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
        );
      }
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleInsertMention = async () => {
    if (!selectedFile) return;
    const mentionTag = `@${selectedFile.relativePath}`;

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('claw:insert-mention', {
          detail: {
            type: 'file',
            label: selectedFile.relativePath,
            value: selectedFile.path,
            content: previewContent || undefined,
          },
        }),
      );
    }

    try {
      await navigator.clipboard.writeText(mentionTag);
    } catch {
      // ignore clipboard errors
    }
    setInsertedMention(true);
  };

  if (!activeWorkspace) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
        <div className="flex size-10 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground">
          <FolderIcon className="size-4" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">尚未绑定工作区</p>
          <p className="max-w-[260px] text-xs leading-relaxed text-muted-foreground">
            在左侧边栏选择或新建本地目录工作区后，可在此浏览文件树、查看 Git 分支状态并插入{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">@文件</code> 引用。
          </p>
        </div>
      </div>
    );
  }

  const git = activeContext?.gitStatus;
  const rulesFiles = activeContext?.rulesFiles ?? [];
  const previewLines = previewContent ? previewContent.replace(/\r\n/g, '\n').split('\n') : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
      {/* 工作区摘要头 */}
      <div className="rounded-lg border bg-card/80 p-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-foreground">
                {activeWorkspace.name}
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {totalFiles} 文件
              </span>
            </div>
            <p
              className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground"
              title={activeWorkspace.rootPath}
            >
              {activeWorkspace.rootPath}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            onClick={() => void refreshActiveContext()}
            disabled={contextLoading}
            aria-label="刷新工作区文件树"
            title="刷新工作区与 Git 状态"
          >
            <RefreshCwIcon className={cn('size-3.5', contextLoading && 'animate-spin')} />
          </Button>
        </div>

        {/* Git 状态与规则文件徽章 */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {git?.isRepo ? (
            <>
              <Badge variant="secondary" className="gap-1 px-1.5 py-0.5 font-mono text-[10.5px]">
                <GitBranchIcon className="size-3 text-primary" />
                <span>{git.branch ?? 'HEAD'}</span>
              </Badge>
              <Badge
                variant="outline"
                className={cn(
                  'gap-1 px-1.5 py-0.5 text-[10.5px] tabular-nums',
                  git.dirtyCount > 0
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                )}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    git.dirtyCount > 0 ? 'bg-amber-500' : 'bg-emerald-500',
                  )}
                />
                <span>{git.dirtyCount > 0 ? `${git.dirtyCount} 处变更` : '工作区干净'}</span>
              </Badge>
            </>
          ) : (
            <Badge variant="outline" className="px-1.5 py-0.5 text-[10.5px] text-muted-foreground">
              非 Git 仓库
            </Badge>
          )}

          {rulesFiles.map((rule) => (
            <Badge
              key={rule.path}
              variant="outline"
              className="gap-1 border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-700 dark:text-emerald-300"
            >
              <ShieldCheckIcon className="size-3" />
              <span>{rule.name}</span>
            </Badge>
          ))}
        </div>
      </div>

      {/* 文件过滤框 */}
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input
          type="text"
          value={filterQuery}
          onChange={(e) => setFilterQuery(e.target.value)}
          placeholder="筛选工作区文件…"
          className="h-8 w-full rounded-md border bg-background pr-2.5 pl-8 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
        />
      </div>

      {/* 文件树 */}
      <div
        className={cn(
          'min-h-[140px] overflow-auto rounded-lg border bg-card/50 p-1.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
          selectedFile ? 'max-h-[42%] shrink-0' : 'flex-1',
        )}
      >
        {contextLoading && fileTree.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>正在扫描文件树…</span>
          </div>
        ) : filteredTree.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            {filterQuery.trim() ? '没有匹配该关键字的文件' : '工作区暂无可展示文件'}
          </div>
        ) : (
          filteredTree.map((node) => (
            <FileTreeRow
              key={node.path}
              node={node}
              depth={0}
              expandedDirs={effectiveExpandedDirs}
              selectedPath={selectedFile?.path ?? null}
              gitStatusMap={gitStatusMap}
              onToggleDir={handleToggleDir}
              onSelectFile={handleSelectFile}
            />
          ))
        )}
      </div>

      {/* 内嵌文本文件预览区 */}
      {selectedFile && (
        <div
          key={selectedFile.path}
          data-testid="file-preview-pane"
          className="claw-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card whitespace-pre-wrap break-words"
        >
          <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-2.5 py-1.5">
            <div className="min-w-0">
              <p className="truncate font-mono text-xs font-medium text-foreground">
                {selectedFile.relativePath}
              </p>
              <p className="text-[10.5px] text-muted-foreground tabular-nums">
                {formatBytes(selectedFile.size)}
                {previewLines.length > 0 ? ` · ${previewLines.length} 行` : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="default"
                className="claw-press h-7 gap-1 bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90"
                onClick={handleInsertMention}
              >
                {insertedMention ? (
                  <>
                    <CheckIcon className="size-3.5" />
                    <span>已插入 @引用</span>
                  </>
                ) : (
                  <>
                    <AtSignIcon className="size-3.5" />
                    <span>插入 @文件 引用</span>
                  </>
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="claw-press size-7"
                onClick={() => {
                  restoredPathRef.current = null;
                  setSelectedFile(null);
                  setPreviewContent('');
                  onSelectionChange?.(null);
                }}
                aria-label="关闭文件预览"
              >
                <XIcon className="size-3.5" />
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-2.5 font-mono text-[11.5px] leading-relaxed">
            {previewLoading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                <Spinner size="sm" />
                <span>正在读取文件内容…</span>
              </div>
            ) : previewError ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                无法读取文件内容：{previewError}
              </div>
            ) : (
              <div>
                {previewLines.map((line, idx) => (
                  <div key={idx} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-2">
                    <span className="text-right text-[10.5px] text-muted-foreground/60 tabular-nums select-none">
                      {idx + 1}
                    </span>
                    <FilePreviewCodeLine
                      fragment={highlightedFragments?.[idx] ?? null}
                      fallback={line}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
