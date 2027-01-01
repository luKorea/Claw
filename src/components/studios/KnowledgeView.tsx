import { lazy, Suspense, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  DatabaseIcon,
  FilePlus2Icon,
  FileTextIcon,
  FolderUpIcon,
  LayersIcon,
  NetworkIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react';

import { pickLocalDirectory, pickLocalFiles } from '@/lib/local-picker';
import {
  isTauriRuntime,
  isTestRuntime,
  shouldUseBrowserFallback,
  tauriInvoke,
} from '@/lib/tauri-bridge';
import { cn } from '@/lib/utils';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { KbDocument, KnowledgeBase } from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

const KnowledgeGraphPane = lazy(() =>
  import('./KnowledgeGraphPane').then((m) => ({ default: m.KnowledgeGraphPane })),
);

type KnowledgeWorkspaceTab = 'docs' | 'graph';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlightExcerpt(text: string, query: string): ReactNode {
  const terms = Array.from(
    new Set(
      query
        .trim()
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  );
  if (terms.length === 0) return text;

  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  const lowerTerms = new Set(terms.map((t) => t.toLowerCase()));

  return parts.map((part, idx) =>
    lowerTerms.has(part.toLowerCase()) ? (
      <mark
        key={idx}
        className="rounded-xs bg-primary/15 font-medium text-foreground"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

interface CreateKbDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string, description: string, embeddingModel: string | null) => Promise<void>;
}

const LOCAL_HYBRID_ENGINE_ID = 'local-hybrid-fts5';

function CreateKbDialog({ open, onOpenChange, onCreate }: CreateKbDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setError(null);
    }
  }, [open]);

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('知识库名称不能为空');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate(name.trim(), description.trim(), LOCAL_HYBRID_ENGINE_ID);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建本地知识库</DialogTitle>
          <DialogDescription>
            基于本机 SQLite FTS5 与本地混合检索引擎，支持离线秒级检索 Markdown、代码与文档。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="kb-name">知识库名称</Label>
            <Input
              id="kb-name"
              value={name}
              placeholder="例如：架构规范与技术文档"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kb-desc">简介</Label>
            <Textarea
              id="kb-desc"
              value={description}
              placeholder="描述收录范围，便于 Agent 自动选择检索源"
              className="min-h-20 text-xs"
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>本地检索引擎</Label>
            <div className="rounded-lg border border-border/80 bg-muted/30 px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono font-medium text-foreground">
                  {LOCAL_HYBRID_ENGINE_ID}
                </code>
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                  离线零依赖
                </Badge>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                使用本机 SQLite FTS5 全文倒排 + 本地语义哈希混合打分，无需外部 Embedding API。
              </p>
            </div>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={saving}>
            {saving && <Spinner size="sm" />}
            创建知识库
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type IngestMode = 'paths' | 'text';

interface IngestPathsDialogProps {
  open: boolean;
  kbName: string;
  presetPaths: string[];
  ingesting: boolean;
  onOpenChange: (open: boolean) => void;
  onIngest: (paths: string[]) => Promise<void>;
  onIngestText: (fileName: string, content: string) => Promise<void>;
}

function normalizeNoteFileName(rawTitle: string): string {
  const cleaned = rawTitle
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-');
  if (!cleaned) return `kb-note-${Date.now()}.md`;
  return /\.[a-z0-9]{1,8}$/i.test(cleaned) ? cleaned : `${cleaned}.md`;
}

function IngestPathsDialog({
  open,
  kbName,
  presetPaths,
  ingesting,
  onOpenChange,
  onIngest,
  onIngestText,
}: IngestPathsDialogProps) {
  const [mode, setMode] = useState<IngestMode>('paths');
  const [pathsText, setPathsText] = useState('');
  const [noteTitle, setNoteTitle] = useState('custom-note.md');
  const [noteBody, setNoteBody] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode('paths');
      setPathsText(presetPaths.join('\n'));
      setNoteTitle('custom-note.md');
      setNoteBody('');
      setError(null);
    }
  }, [open, presetPaths]);

  const handleSubmit = async () => {
    setError(null);
    try {
      if (mode === 'paths') {
        const paths = pathsText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        if (paths.length === 0) {
          setError('请至少填写一个本地文件路径或目录路径');
          return;
        }
        await onIngest(paths);
      } else {
        const trimmedBody = noteBody.trim();
        if (!trimmedBody) {
          setError('请粘贴或输入要索引的 Markdown / 文本内容');
          return;
        }
        const safeName = normalizeNoteFileName(noteTitle);
        await onIngestText(safeName, trimmedBody);
      }
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-3 overflow-hidden sm:max-w-lg">
        <DialogHeader className="shrink-0">
          <DialogTitle>导入文档到「{kbName}」</DialogTitle>
          <DialogDescription>
            支持批量录入本地文件/目录路径，或直接粘贴 Markdown / 纯文本片段建立离线索引。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-1 pt-1 pb-2">
          <div
            role="group"
            aria-label="文档导入方式"
            className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/30 p-0.5"
          >
            <button
              type="button"
              onClick={() => {
                setMode('paths');
                setError(null);
              }}
              className={cn(
                'claw-press rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150',
                mode === 'paths'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              按文件 / 目录路径
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('text');
                setError(null);
              }}
              className={cn(
                'claw-press rounded-md px-3 py-1.5 text-xs font-medium transition-colors duration-150',
                mode === 'text'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              粘贴 Markdown / 文本
            </button>
          </div>

          {mode === 'paths' ? (
            <div className="space-y-1.5">
              <Label htmlFor="kb-ingest-paths">文件 / 目录路径（每行一条）</Label>
              <Textarea
                id="kb-ingest-paths"
                value={pathsText}
                spellCheck={false}
                className="min-h-32 font-mono text-xs"
                placeholder="/path/to/docs/architecture.md"
                onChange={(e) => setPathsText(e.target.value)}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="kb-ingest-note-title">文档标题 / 文件名</Label>
                <Input
                  id="kb-ingest-note-title"
                  value={noteTitle}
                  placeholder="例如：release-checklist.md"
                  className="font-mono text-xs"
                  onChange={(e) => setNoteTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-ingest-note-body">Markdown / 文本正文</Label>
                <Textarea
                  id="kb-ingest-note-body"
                  value={noteBody}
                  spellCheck={false}
                  className="min-h-36 font-mono text-xs leading-relaxed"
                  placeholder="直接粘贴技术方案、架构规范、API 契约或会议纪要..."
                  onChange={(e) => setNoteBody(e.target.value)}
                />
              </div>
            </div>
          )}

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter className="mt-1 shrink-0 border-t border-border/70 bg-background pt-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={() => void handleSubmit()} disabled={ingesting}>
            {ingesting && <Spinner size="sm" />}
            开始切片索引
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Claw 2.0 本地混合 RAG 知识库工作台（SQLite FTS5 + Embedding Cosine）。
 */
export function KnowledgeView() {
  const knowledgeBases = useKnowledgeStore((s) => s.knowledgeBases);
  const documentsByKb = useKnowledgeStore((s) => s.documentsByKb);
  const selectedKbIds = useKnowledgeStore((s) => s.selectedKbIds);
  const lastSearchHits = useKnowledgeStore((s) => s.lastSearchHits);
  const hydrated = useKnowledgeStore((s) => s.hydrated);
  const loading = useKnowledgeStore((s) => s.loading);
  const ingesting = useKnowledgeStore((s) => s.ingesting);
  const searching = useKnowledgeStore((s) => s.searching);
  const storeError = useKnowledgeStore((s) => s.error);
  const hydrate = useKnowledgeStore((s) => s.hydrate);
  const toggleSelectedKb = useKnowledgeStore((s) => s.toggleSelectedKb);
  const createKnowledgeBase = useKnowledgeStore((s) => s.createKnowledgeBase);
  const deleteKnowledgeBase = useKnowledgeStore((s) => s.deleteKnowledgeBase);
  const loadDocuments = useKnowledgeStore((s) => s.loadDocuments);
  const ingestPaths = useKnowledgeStore((s) => s.ingestPaths);
  const deleteDocument = useKnowledgeStore((s) => s.deleteDocument);
  const search = useKnowledgeStore((s) => s.search);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  const [activeKbId, setActiveKbId] = useState<string | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<KnowledgeWorkspaceTab>('docs');
  const [createOpen, setCreateOpen] = useState(false);
  const [ingestDialogOpen, setIngestDialogOpen] = useState(false);
  const [deletingKb, setDeletingKb] = useState<KnowledgeBase | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<KbDocument | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [topK, setTopK] = useState('6');
  const [searchAllKbs, setSearchAllKbs] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchRunSeq, setSearchRunSeq] = useState(0);
  const prevSelectedKbIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated) void hydrate();
  }, [hydrate, hydrated]);

  const activeKb = useMemo(() => {
    if (activeKbId) {
      const found = knowledgeBases.find((kb) => kb.id === activeKbId);
      if (found) return found;
    }
    return knowledgeBases[0] ?? null;
  }, [activeKbId, knowledgeBases]);

  const selectedKbId = activeKb?.id ?? null;

  // 切换左侧知识库时自动清空上一个知识库的检索命中与状态，避免残留跨库结果
  useEffect(() => {
    if (
      prevSelectedKbIdRef.current !== null &&
      prevSelectedKbIdRef.current !== selectedKbId
    ) {
      useKnowledgeStore.setState({ lastSearchHits: [] });
      setHasSearched(false);
    }
    prevSelectedKbIdRef.current = selectedKbId;
  }, [selectedKbId]);

  const handleSelectKb = (kbId: string) => {
    if (kbId !== selectedKbId) {
      useKnowledgeStore.setState({ lastSearchHits: [] });
      setHasSearched(false);
    }
    setActiveKbId(kbId);
  };

  useEffect(() => {
    if (!activeKb) return;
    if (documentsByKb[activeKb.id] === undefined) {
      void loadDocuments(activeKb.id).catch(() => {});
    }
  }, [activeKb, documentsByKb, loadDocuments]);

  const activeDocs = useMemo(
    () => (activeKb ? documentsByKb[activeKb.id] ?? [] : []),
    [activeKb, documentsByKb],
  );

  const presetDemoPaths = useMemo(() => {
    const root = activeWorkspace?.rootPath ?? '/Users/demo/projects/claw-client';
    return [`${root}/AGENTS.md`, `${root}/README.md`];
  }, [activeWorkspace?.rootPath]);

  const handleImportClick = async () => {
    if (!activeKb) return;
    setActionError(null);

    if (isTestRuntime()) {
      setIngestDialogOpen(true);
      return;
    }

    try {
      const picked = await pickLocalFiles({
        title: `选择导入到「${activeKb.name}」的文档`,
      });
      if (!picked || picked.paths.length === 0) return;
      if (picked.files.length > 0) {
        const { registerBrowserWorkspaceFiles } = await import('@/lib/browser-fallback');
        registerBrowserWorkspaceFiles('/local/uploads', picked.files);
      }
      await ingestPaths(activeKb.id, picked.paths);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportDirectoryClick = async () => {
    if (!activeKb) return;
    setActionError(null);

    if (isTestRuntime()) {
      setIngestDialogOpen(true);
      return;
    }

    try {
      const picked = await pickLocalDirectory(`选择导入到「${activeKb.name}」的本地目录`);
      if (!picked) return;
      if (picked.files.length > 0) {
        const { registerBrowserWorkspaceFiles } = await import('@/lib/browser-fallback');
        registerBrowserWorkspaceFiles(picked.rootPath, picked.files);
        await ingestPaths(
          activeKb.id,
          picked.files.map((f) => `${picked.rootPath}/${f.relativePath}`),
        );
      } else {
        await ingestPaths(activeKb.id, [picked.rootPath]);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleIngestDirectText = async (fileName: string, content: string) => {
    if (!activeKb) return;
    setActionError(null);
    const baseRoot =
      activeWorkspace?.rootPath?.replace(/\/+$/, '') ??
      (isTauriRuntime() ? '~' : '/Users/demo/projects/claw-client');
    const notesDir = `${baseRoot}/.claw/kb-notes`;
    const targetPath = `${notesDir}/${fileName}`;

    if (shouldUseBrowserFallback()) {
      const { registerBrowserWorkspaceFiles } = await import('@/lib/browser-fallback');
      registerBrowserWorkspaceFiles(notesDir, [
        {
          relativePath: fileName,
          content,
        },
      ]);
      await ingestPaths(activeKb.id, [targetPath]);
      return;
    }

    const written = await tauriInvoke<{ path?: string }>('write_text_file', {
      path: targetPath,
      content,
    });
    await ingestPaths(activeKb.id, [written?.path || targetPath]);
  };

  const handleRunSearch = async () => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const kbIds = searchAllKbs
      ? knowledgeBases.map((kb) => kb.id)
      : activeKb
        ? [activeKb.id]
        : [];
    setHasSearched(true);
    await search(trimmed, kbIds, Number(topK) || 6);
    setSearchRunSeq((seq) => seq + 1);
  };

  const maxScore = useMemo(() => {
    if (lastSearchHits.length === 0) return 1;
    return Math.max(...lastSearchHits.map((h) => h.score), 0.001);
  }, [lastSearchHits]);

  return (
    <div className="claw-view-enter flex h-full min-h-0 w-full min-w-0 flex-1 flex-col bg-background">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border/70 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <DatabaseIcon className="size-4 shrink-0 text-primary" />
          <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
            本地混合 RAG 知识库
          </h1>
          <Badge variant="secondary" className="shrink-0 px-1.5 py-0.5 text-[11px] tabular-nums">
            {knowledgeBases.length} 个知识库 · {selectedKbIds.length} 个对话激活
          </Badge>
          <p className="hidden lg:inline min-w-0 truncate text-xs text-muted-foreground">
            离线 SQLite FTS5 全文检索 + 混合向量召回，随时供 @知识库 与 kb_search 调用
          </p>
        </div>
        <Button size="sm" className="claw-press h-8 shrink-0 text-xs" onClick={() => setCreateOpen(true)}>
          <PlusIcon className="size-3.5" />
          新建知识库
        </Button>
      </header>

      {(actionError || storeError) && (
        <div className="claw-panel-enter mx-5 mt-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {actionError ?? storeError}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto p-5 lg:grid-cols-[276px_minmax(0,1fr)] lg:overflow-hidden">
        {/* 左侧知识库列表 */}
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/70 bg-muted/20 px-3.5 text-xs font-medium text-muted-foreground">
            <span>知识库列表</span>
            <Badge variant="secondary" className="px-1.5 py-0 text-[11px] tabular-nums">
              {knowledgeBases.length}
            </Badge>
          </div>
          <div className="min-h-0 flex-1 divide-y overflow-y-auto">
            {loading && knowledgeBases.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                <Spinner size="sm" />
                加载知识库...
              </div>
            ) : knowledgeBases.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                暂无知识库，点击右上角「新建知识库」开始导入私有资料。
              </div>
            ) : (
              knowledgeBases.map((kb) => {
                const isActive = selectedKbId === kb.id;
                const isSelectedForChat = selectedKbIds.includes(kb.id);
                const recallSwitchId = `kb-recall-${kb.id}`;
                return (
                  <div
                    key={kb.id}
                    className={cn(
                      'group relative flex flex-col gap-2 px-3.5 py-3 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:bg-muted/40',
                      isActive && 'bg-primary/6',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute inset-y-2 left-0 w-0.5 rounded-r bg-primary transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                        isActive ? 'scale-y-100 opacity-100' : 'scale-y-50 opacity-0',
                      )}
                    />
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleSelectKb(kb.id)}
                        className="claw-press min-w-0 flex-1 text-left"
                      >
                        <div className="truncate text-sm font-medium text-foreground">
                          {kb.name}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                          {kb.description || '未填写简介'}
                        </p>
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="claw-press"
                        aria-label={`删除知识库 ${kb.name}`}
                        onClick={() => setDeletingKb(kb)}
                      >
                        <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                      </Button>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-muted-foreground tabular-nums">
                        {kb.documentCount ?? documentsByKb[kb.id]?.length ?? 0} 文档 ·{' '}
                        {kb.chunkCount ?? 0} 分块
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Switch
                          id={recallSwitchId}
                          aria-label={`对话召回 ${kb.name}`}
                          checked={isSelectedForChat}
                          onCheckedChange={() => toggleSelectedKb(kb.id)}
                          className="scale-90"
                        />
                        <Label
                          htmlFor={recallSwitchId}
                          className="cursor-pointer text-[11px] font-normal text-muted-foreground select-none"
                        >
                          对话召回
                        </Label>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* 右侧文档与混合检索工作区 */}
        <section className="flex min-h-0 flex-col p-0.5 lg:overflow-y-auto lg:pr-1">
          <div
            key={selectedKbId ?? 'empty'}
            className="claw-panel-enter flex flex-1 flex-col gap-4"
          >
            {!activeKb ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed py-16 text-center">
                <DatabaseIcon className="size-9 text-muted-foreground/40" />
                <p className="mt-3 text-sm font-medium">请选择或新建一个知识库</p>
                <Button size="sm" className="claw-press mt-4" onClick={() => setCreateOpen(true)}>
                  <PlusIcon className="size-4" />
                  新建知识库
                </Button>
              </div>
            ) : (
              <>
                {/* 视图切换条：文档与检索 | 知识图谱 (GraphRAG) */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/75 bg-card px-3.5 py-2 shadow-2xs">
                  <div
                    role="tablist"
                    aria-label="知识库视图模式"
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={workspaceTab === 'docs'}
                      onClick={() => setWorkspaceTab('docs')}
                      className={cn(
                        'claw-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                        workspaceTab === 'docs'
                          ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <FileTextIcon className="size-3.5" />
                      <span>文档与检索</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={workspaceTab === 'graph'}
                      onClick={() => setWorkspaceTab('graph')}
                      className={cn(
                        'claw-press inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                        workspaceTab === 'graph'
                          ? 'bg-background text-foreground shadow-2xs dark:bg-surface-elevated'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <NetworkIcon className="size-3.5" />
                      <span>知识图谱 (GraphRAG)</span>
                    </button>
                  </div>
                  <span className="hidden truncate text-[11px] text-muted-foreground sm:inline">
                    {workspaceTab === 'docs'
                      ? '本地 SQLite FTS5 文档切片索引与即时检索测试'
                      : '纯 SQLite Float32 向量 + 2-hop 实体关系图谱混合召回'}
                  </span>
                </div>

                {workspaceTab === 'graph' ? (
                  <Suspense
                    fallback={
                      <div className="flex items-center justify-center gap-2 rounded-xl border bg-card py-16 text-xs text-muted-foreground">
                        <Spinner size="sm" />
                        <span>正在载入知识图谱 (GraphRAG)…</span>
                      </div>
                    }
                  >
                    <KnowledgeGraphPane kbId={activeKb.id} kbName={activeKb.name} />
                  </Suspense>
                ) : (
                  <>
                {/* 知识库文档管理卡片（h-12 顶栏与左侧知识库列表顶栏水平对齐，1024px 窄屏不挤压） */}
                <div className="overflow-hidden rounded-xl border bg-card">
                  <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/20 px-4 py-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <h2 className="truncate text-sm font-semibold">{activeKb.name}</h2>
                      <Badge
                        variant="outline"
                        className="hidden shrink-0 font-mono text-[10px] xl:inline-flex"
                      >
                        {LOCAL_HYBRID_ENGINE_ID}
                      </Badge>
                      {activeKb.description && (
                        <span className="hidden min-w-0 truncate text-xs text-muted-foreground 2xl:inline">
                          {activeKb.description}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        className="claw-press h-7 gap-1 px-2.5 text-xs whitespace-nowrap"
                        onClick={() => void handleImportClick()}
                        disabled={ingesting}
                      >
                        {ingesting ? <Spinner size="sm" /> : <FilePlus2Icon className="size-3.5" />}
                        导入文件
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="claw-press h-7 gap-1 px-2.5 text-xs whitespace-nowrap"
                        onClick={() => void handleImportDirectoryClick()}
                        disabled={ingesting}
                      >
                        <FolderUpIcon className="size-3.5" />
                        导入目录
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="路径或文本导入"
                        title="手动录入路径或粘贴 Markdown 文本"
                        className="claw-press size-7 text-muted-foreground hover:text-foreground"
                        onClick={() => {
                          setActionError(null);
                          setIngestDialogOpen(true);
                        }}
                        disabled={ingesting}
                      >
                        <FileTextIcon className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div key={`docs-${activeDocs.length}`} className="claw-panel-enter divide-y">
                    {activeDocs.length === 0 ? (
                      <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                        该知识库暂无文档，点击「导入文件」「导入目录」或右侧文本按钮添加 Markdown、代码与文本资料。
                      </div>
                    ) : (
                      activeDocs.map((doc) => (
                        <div
                          key={doc.id}
                          className="claw-panel-enter flex items-center justify-between gap-3 px-4 py-2.5 transition-colors duration-150 hover:bg-muted/35"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileTextIcon className="size-4 shrink-0 text-primary/80" />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-xs font-medium">{doc.title}</span>
                                {doc.mimeType && (
                                  <Badge
                                    variant="secondary"
                                    className="px-1.5 py-0 font-mono text-[10px]"
                                  >
                                    {doc.mimeType}
                                  </Badge>
                                )}
                              </div>
                              <p className="truncate font-mono text-[11px] text-muted-foreground">
                                {doc.sourcePath}
                              </p>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground tabular-nums">
                            <span>{formatBytes(doc.sizeBytes)}</span>
                            <span className="inline-flex items-center gap-1 rounded bg-muted/50 px-1.5 py-0.5 text-[11px]">
                              <LayersIcon className="size-3" />
                              {doc.chunkCount} {doc.chunkCount === 1 ? 'chunk' : 'chunks'}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="claw-press"
                              aria-label={`删除文档 ${doc.title}`}
                              onClick={() => setDeletingDoc(doc)}
                            >
                              <Trash2Icon className="size-3.5 hover:text-destructive" />
                            </Button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* 混合检索测试台 */}
                <div className="rounded-xl border bg-card p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">混合检索测试台</h3>
                      <p className="text-xs text-muted-foreground">
                        实时验证 FTS5 + 语义召回排序与片段命中高亮。
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <div className="flex items-center gap-1.5">
                        <Switch
                          id="kb-search-all-switch"
                          aria-label="跨全部知识库"
                          checked={searchAllKbs}
                          onCheckedChange={setSearchAllKbs}
                        />
                        <Label
                          htmlFor="kb-search-all-switch"
                          className="cursor-pointer text-xs font-normal whitespace-nowrap text-muted-foreground select-none"
                        >
                          跨全部知识库
                        </Label>
                      </div>
                      <Select value={topK} onValueChange={setTopK}>
                        <SelectTrigger className="h-8 w-24 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="4">Top 4</SelectItem>
                          <SelectItem value="6">Top 6</SelectItem>
                          <SelectItem value="10">Top 10</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRunSearch();
                    }}
                  >
                    <div className="relative flex-1">
                      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="输入自然语言问题或关键词，例如：审批门禁、IPC、Checkpoint..."
                        className="pl-8 text-xs"
                      />
                    </div>
                    <Button
                      type="submit"
                      size="sm"
                      className="claw-press"
                      disabled={searching || !searchQuery.trim()}
                    >
                      {searching ? <Spinner size="sm" /> : <SearchIcon className="size-3.5" />}
                      检索测试
                    </Button>
                  </form>

                  <div className="mt-4">
                    {searching ? (
                      <div className="claw-panel-enter flex items-center gap-2 py-6 text-xs text-muted-foreground">
                        <Spinner size="sm" />
                        正在执行本地混合检索...
                      </div>
                    ) : lastSearchHits.length > 0 ? (
                      <div
                        key={`hits-${searchRunSeq}-${lastSearchHits.length}`}
                        className="claw-panel-enter space-y-2.5"
                      >
                        {lastSearchHits.map((hit, index) => {
                          const pct = Math.min(
                            100,
                            Math.max(8, Math.round((hit.score / maxScore) * 100)),
                          );
                          return (
                            <div
                              key={hit.chunkId}
                              className="claw-panel-enter rounded-lg border bg-muted/20 p-3 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded bg-primary/10 font-mono text-[10px] font-semibold text-primary tabular-nums">
                                    #{index + 1}
                                  </span>
                                  <span className="truncate text-xs font-semibold">
                                    {hit.documentTitle}
                                  </span>
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    chunk #{hit.chunkIndex}
                                  </span>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  <div className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
                                    <div
                                      className="h-full rounded-full bg-primary transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                  <span className="font-mono text-[11px] font-medium text-primary tabular-nums">
                                    {hit.score.toFixed(2)}
                                  </span>
                                </div>
                              </div>

                              <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                                {hit.sourcePath}
                              </p>
                              <p className="mt-2 text-xs leading-relaxed text-foreground/90">
                                {highlightExcerpt(hit.content, searchQuery)}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    ) : hasSearched ? (
                      <div className="claw-panel-enter rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                        未命中相关片段，尝试换个关键词或导入更多本地文档。
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed py-6 text-center text-xs text-muted-foreground">
                        输入查询词测试当前知识库的混合召回效果与相关度分数。
                      </div>
                    )}
                  </div>
                </div>
                  </>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      <CreateKbDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={async (name, description, embeddingModel) => {
          const created = await createKnowledgeBase(name, description, embeddingModel);
          setActiveKbId(created.id);
        }}
      />

      <IngestPathsDialog
        open={ingestDialogOpen}
        kbName={activeKb?.name ?? ''}
        presetPaths={presetDemoPaths}
        ingesting={ingesting}
        onOpenChange={setIngestDialogOpen}
        onIngest={async (paths) => {
          if (!activeKb) return;
          await ingestPaths(activeKb.id, paths);
        }}
        onIngestText={handleIngestDirectText}
      />

      <ConfirmDialog
        open={Boolean(deletingKb)}
        onOpenChange={(open) => {
          if (!open) setDeletingKb(null);
        }}
        title={`删除知识库「${deletingKb?.name ?? ''}」`}
        description="会移除该知识库的全部文档索引与向量分块（不会删除你磁盘上的源文件）。"
        confirmText="删除"
        destructive
        onConfirm={async () => {
          if (deletingKb) {
            await deleteKnowledgeBase(deletingKb.id);
            setDeletingKb(null);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingDoc)}
        onOpenChange={(open) => {
          if (!open) setDeletingDoc(null);
        }}
        title={`移除索引文档「${deletingDoc?.title ?? ''}」`}
        description="仅从本地知识库索引中移除，不会删除磁盘源文件。"
        confirmText="移除"
        destructive
        onConfirm={async () => {
          if (deletingDoc && activeKb) {
            await deleteDocument(activeKb.id, deletingDoc.id);
            setDeletingDoc(null);
          }
        }}
      />
    </div>
  );
}
