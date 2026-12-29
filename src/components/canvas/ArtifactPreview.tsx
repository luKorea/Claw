import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  ArrowUpDownIcon,
  CheckIcon,
  Code2Icon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileCode2Icon,
  LayersIcon,
  MinusIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  WrapTextIcon,
} from 'lucide-react';

import {
  buildArtifactFilename,
  buildHtmlSandboxDoc,
  buildReactSandboxDoc,
  buildSvgSandboxDoc,
  getArtifactKindLabel,
  groupArtifactsByTitle,
  parseCsvTable,
  sanitizeSvgElement,
} from '@/components/canvas/canvas-utils';
import { Markdown } from '@/components/chat/Markdown';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useArtifactsStore } from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { useSettingsStore } from '@/stores/settings';
import type { ArtifactItem } from '@/types/workstation';

type ViewMode = 'preview' | 'code';

let mermaidRenderCounter = 0;

const LIGHT_MERMAID_THEME_VARS = {
  background: 'transparent',
  mainBkg: '#ffffff',
  nodeBorder: '#d4d4d4',
  nodeTextColor: '#1f1f1f',
  primaryColor: '#ffffff',
  primaryTextColor: '#1f1f1f',
  primaryBorderColor: '#d4d4d4',
  secondaryColor: '#f5f5f5',
  tertiaryColor: '#fafafa',
  lineColor: '#737373',
  textColor: '#1f1f1f',
  actorBkg: '#ffffff',
  actorBorder: '#d4d4d4',
  actorTextColor: '#1f1f1f',
  signalColor: '#525252',
  signalTextColor: '#1f1f1f',
  noteBkgColor: '#f5f5f5',
  noteBorderColor: '#d4d4d4',
  noteTextColor: '#262626',
  edgeLabelBackground: '#f7f7f7',
  clusterBkg: '#f7f7f7',
  clusterBorder: '#e5e5e5',
} as const;

const DARK_MERMAID_THEME_VARS = {
  background: 'transparent',
  mainBkg: '#262626',
  nodeBorder: '#525252',
  nodeTextColor: '#f5f5f5',
  primaryColor: '#262626',
  primaryTextColor: '#f5f5f5',
  primaryBorderColor: '#525252',
  secondaryColor: '#1f1f1f',
  tertiaryColor: '#1c1c1c',
  lineColor: '#a3a3a3',
  textColor: '#f5f5f5',
  actorBkg: '#262626',
  actorBorder: '#525252',
  actorTextColor: '#f5f5f5',
  signalColor: '#d4d4d4',
  signalTextColor: '#f5f5f5',
  noteBkgColor: '#1f1f1f',
  noteBorderColor: '#525252',
  noteTextColor: '#e5e5e5',
  edgeLabelBackground: '#1f1f1f',
  clusterBkg: '#1c1c1c',
  clusterBorder: '#404040',
} as const;

function readDomDarkClass(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function useIsDarkTheme(): boolean {
  const theme = useSettingsStore((s) => s.theme);
  const [domDark, setDomDark] = useState<boolean>(readDomDarkClass);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const root = document.documentElement;
    const sync = () => {
      const next = root.classList.contains('dark');
      setDomDark((prev) => (prev === next ? prev : next));
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return domDark;
}

/** 懒加载 Mermaid SVG 渲染器（strict 安全模式 + 与聊天消息一致的中性主题 + 缩放控制）。 */
function MermaidArtifactRenderer({ content, isDark }: { content: string; isDark: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [rendering, setRendering] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(100);

  useEffect(() => {
    let cancelled = false;
    setRendering(true);
    setError(null);

    const renderDiagram = async () => {
      try {
        const mermaidMod = await import('mermaid');
        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables: isDark ? DARK_MERMAID_THEME_VARS : LIGHT_MERMAID_THEME_VARS,
        });
        mermaidRenderCounter += 1;
        const renderId = `claw_mermaid_${mermaidRenderCounter}`;
        const { svg } = await mermaid.render(renderId, content);
        if (cancelled) return;

        const container = containerRef.current;
        if (container) {
          const cleanSvg = sanitizeSvgElement(svg);
          if (cleanSvg) {
            const imported = document.importNode(cleanSvg, true);
            const prevStyle = imported.getAttribute('style');
            imported.setAttribute(
              'style',
              `${prevStyle ? `${prevStyle};` : ''}max-width:100%;height:auto;`,
            );
            container.replaceChildren(imported);
          } else {
            throw new Error('Mermaid 返回了无效的 SVG 结构');
          }
        }
        setRendering(false);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setRendering(false);
      } finally {
        if (typeof document !== 'undefined') {
          document.getElementById(`dclaw_mermaid_${mermaidRenderCounter}`)?.remove();
        }
      }
    };

    void renderDiagram();

    return () => {
      cancelled = true;
    };
  }, [content, isDark]);

  return (
    <div className="flex min-h-[260px] flex-1 flex-col overflow-hidden bg-surface-subtle/50 dark:bg-[#1a1a1a]">
      <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-background/80 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="font-mono">Mermaid Diagram</span>
        <div
          role="group"
          aria-label="Mermaid 缩放控制"
          className="inline-flex items-center rounded-md border border-border/80 bg-card p-0.5"
        >
          <button
            type="button"
            aria-label="缩小图表"
            disabled={zoom <= 50}
            onClick={() => setZoom((z) => Math.max(50, z - 25))}
            className="claw-press inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <MinusIcon className="size-3" />
          </button>
          <button
            type="button"
            aria-label="重置缩放"
            title="重置为 100%"
            onClick={() => setZoom(100)}
            className="claw-press cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-foreground/85 tabular-nums transition-colors hover:bg-muted"
          >
            {zoom}%
          </button>
          <button
            type="button"
            aria-label="放大图表"
            disabled={zoom >= 225}
            onClick={() => setZoom((z) => Math.min(225, z + 25))}
            className="claw-press inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <PlusIcon className="size-3" />
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-auto p-4">
        {rendering && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>正在渲染 Mermaid 图表…</span>
          </div>
        )}
        {error && (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
              <AlertCircleIcon className="size-3.5 shrink-0" />
              <span>Mermaid 渲染失败：{error}</span>
            </div>
            <pre className="overflow-auto rounded-md bg-muted/60 p-3 font-mono text-xs whitespace-pre-wrap break-words">
              {content}
            </pre>
          </div>
        )}
        <div
          ref={containerRef}
          data-testid="mermaid-svg-host"
          style={zoom !== 100 ? { zoom: `${zoom}%` } : undefined}
          className={cn(
            'flex flex-1 items-center justify-center',
            (rendering || error) && 'hidden',
          )}
        />
      </div>
    </div>
  );
}

/** 交互式 CSV 表格渲染器（支持列排序与实时关键字过滤）。 */
function CsvArtifactRenderer({ content }: { content: string }) {
  const table = useMemo(() => parseCsvTable(content), [content]);
  const [filterText, setFilterText] = useState('');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);

  const visibleRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? table.rows.filter((row) => row.some((cell) => cell.toLowerCase().includes(q)))
      : table.rows;

    if (sortCol === null) return filtered;
    return [...filtered].sort((a, b) => {
      const av = a[sortCol] ?? '';
      const bv = b[sortCol] ?? '';
      const an = Number(av);
      const bn = Number(bv);
      const cmp =
        av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)
          ? an - bn
          : av.localeCompare(bv, undefined, { numeric: true });
      return sortAsc ? cmp : -cmp;
    });
  }, [table.rows, filterText, sortCol, sortAsc]);

  const toggleSort = (colIndex: number) => {
    if (sortCol === colIndex) {
      setSortAsc((v) => !v);
    } else {
      setSortCol(colIndex);
      setSortAsc(true);
    }
  };

  if (table.headers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
        CSV 内容为空或格式无法解析
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="过滤表格行…"
            className="h-7 w-full rounded-md border bg-background pr-2 pl-7 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {visibleRows.length} / {table.rows.length} 行
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 border-b bg-muted/85 backdrop-blur-xs">
            <tr>
              {table.headers.map((header, idx) => (
                <th key={idx} className="p-0 font-medium text-muted-foreground">
                  <button
                    type="button"
                    onClick={() => toggleSort(idx)}
                    className="flex w-full cursor-pointer items-center gap-1 px-3 py-2 text-left transition-colors hover:text-foreground"
                  >
                    <span className="truncate">{header}</span>
                    <ArrowUpDownIcon
                      className={cn(
                        'size-3 shrink-0',
                        sortCol === idx ? 'text-accent-foreground' : 'opacity-40',
                      )}
                    />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {visibleRows.map((row, rowIdx) => (
              <tr key={rowIdx} className="transition-colors hover:bg-muted/40">
                {row.map((cell, colIdx) => (
                  <td
                    key={colIdx}
                    className="max-w-[220px] truncate px-3 py-1.5 text-foreground/90 tabular-nums"
                    title={cell}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 带行号与默认自动换行的源码视图。 */
function CodeArtifactView({ content, language }: { content: string; language?: string | null }) {
  const lines = useMemo(() => content.replace(/\r\n/g, '\n').split('\n'), [content]);
  const [softWrap, setSoftWrap] = useState(true);

  return (
    <div
      data-testid="artifact-code-view"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-zinc-950 text-zinc-100 whitespace-pre-wrap break-words"
    >
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400">
        <span className="truncate font-mono">{language || 'text'}</span>
        <div className="flex shrink-0 items-center gap-2">
          <span className="tabular-nums">
            {lines.length} 行 · {content.length} 字符
          </span>
          <button
            type="button"
            aria-pressed={softWrap}
            onClick={() => setSoftWrap((v) => !v)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition-colors',
              softWrap
                ? 'border-zinc-700 bg-zinc-800 text-zinc-100'
                : 'border-zinc-800 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200',
            )}
          >
            <WrapTextIcon className="size-3" />
            <span>换行</span>
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
        {lines.map((line, idx) => (
          <div key={idx} className="grid grid-cols-[2rem_minmax(0,1fr)] gap-2">
            <span className="text-right text-[11px] text-zinc-600 tabular-nums select-none">
              {idx + 1}
            </span>
            <span
              className={cn(
                'min-w-0',
                softWrap
                  ? 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'
                  : 'whitespace-pre',
              )}
            >
              {line || ' '}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function renderArtifactPreviewBody(artifact: ArtifactItem, isDark: boolean) {
  switch (artifact.kind) {
    case 'html':
      return (
        <iframe
          key={artifact.id}
          data-testid="artifact-sandbox-iframe"
          title={artifact.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={buildHtmlSandboxDoc(artifact.content, isDark)}
          className="h-full min-h-[320px] w-full flex-1 border-0 bg-white dark:bg-[#181818]"
        />
      );
    case 'svg':
      return (
        <iframe
          key={artifact.id}
          data-testid="artifact-sandbox-iframe"
          title={artifact.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={buildSvgSandboxDoc(artifact.content, isDark)}
          className="h-full min-h-[300px] w-full flex-1 border-0 bg-card"
        />
      );
    case 'react':
      return (
        <iframe
          key={artifact.id}
          data-testid="artifact-sandbox-iframe"
          title={artifact.title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={buildReactSandboxDoc(artifact.content, artifact.title, isDark)}
          className="h-full min-h-[320px] w-full flex-1 border-0 bg-card"
        />
      );
    case 'mermaid':
      return <MermaidArtifactRenderer content={artifact.content} isDark={isDark} />;
    case 'csv':
      return (
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <CsvArtifactRenderer content={artifact.content} />
        </div>
      );
    case 'markdown':
      return (
        <div className="min-h-0 flex-1 overflow-auto bg-card p-4">
          <Markdown>{artifact.content}</Markdown>
        </div>
      );
    case 'code':
      return <CodeArtifactView content={artifact.content} language={artifact.language} />;
  }
}

/**
 * 右侧画布 — Artifacts 实时预览与版本管理面板
 */
export function ArtifactPreview() {
  const currentConversationId = useConversationsStore((s) => s.currentId);
  const chatConversationId = useChatStore((s) => s.conversationId);
  const conversationId = currentConversationId ?? chatConversationId;
  const byConversation = useArtifactsStore((s) => s.byConversation);
  const activeArtifactId = useArtifactsStore((s) => s.activeArtifactId);
  const loading = useArtifactsStore((s) => s.loading);
  const loadForConversation = useArtifactsStore((s) => s.loadForConversation);
  const setActiveArtifact = useArtifactsStore((s) => s.setActiveArtifact);
  const deleteArtifact = useArtifactsStore((s) => s.deleteArtifact);

  const isDark = useIsDarkTheme();
  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const hasLoadedConversation = conversationId !== null && conversationId in byConversation;

  useEffect(() => {
    if (conversationId && !hasLoadedConversation) {
      void loadForConversation(conversationId);
    }
  }, [conversationId, hasLoadedConversation, loadForConversation]);

  const items = useMemo(
    () => (conversationId ? (byConversation[conversationId] ?? []) : []),
    [conversationId, byConversation],
  );
  const groups = useMemo(() => groupArtifactsByTitle(items), [items]);

  const activeArtifact = useMemo(() => {
    if (items.length === 0) return null;
    if (activeArtifactId) {
      const exact = items.find((item) => item.id === activeArtifactId);
      if (exact) return exact;
    }
    return groups[0]?.latest ?? items[0] ?? null;
  }, [items, groups, activeArtifactId]);

  const activeGroup = useMemo(() => {
    if (!activeArtifact) return null;
    return (
      groups.find((g) => g.versions.some((v) => v.id === activeArtifact.id)) ?? groups[0] ?? null
    );
  }, [groups, activeArtifact]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleCopy = async () => {
    if (!activeArtifact) return;
    try {
      await navigator.clipboard.writeText(activeArtifact.content);
      setCopied(true);
    } catch {
      // ignore clipboard unavailability
    }
  };

  const handleDownload = () => {
    if (!activeArtifact) return;
    const filename = buildArtifactFilename(activeArtifact);
    const blob = new Blob([activeArtifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleDelete = async () => {
    if (!activeArtifact || !conversationId || deleting) return;
    setDeleting(true);
    try {
      await deleteArtifact(conversationId, activeArtifact.id);
    } finally {
      setDeleting(false);
    }
  };

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
        <Spinner size="sm" />
        <span>正在加载 Artifacts…</span>
      </div>
    );
  }

  if (!activeArtifact || !activeGroup) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
        <div className="flex size-10 items-center justify-center rounded-xl border bg-muted/50 text-muted-foreground">
          <LayersIcon className="size-4" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">当前会话暂无 Artifacts</p>
          <p className="max-w-[260px] text-xs leading-relaxed text-muted-foreground">
            助手输出 HTML、React、SVG、Mermaid、CSV 或调用{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">create_artifact</code>{' '}
            后，会自动在此处按版本呈现。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Artifact 列表选择器（按标题分组） */}
      {groups.length > 1 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/60 bg-surface-subtle/40 px-3 py-2">
          {groups.map((group) => {
            const isSelected = group.key === activeGroup.key;
            return (
              <button
                key={group.key}
                type="button"
                onClick={() => setActiveArtifact(group.latest.id)}
                className={cn(
                  'claw-press inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
                  isSelected
                    ? 'border-primary/40 bg-primary/10 font-medium text-accent-foreground shadow-2xs dark:bg-primary/15'
                    : 'border-border/70 bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                <FileCode2Icon className="size-3 shrink-0" />
                <span className="max-w-[140px] truncate">{group.title}</span>
                {group.versions.length > 1 && (
                  <span className="text-[10px] opacity-75 tabular-nums">
                    v{group.latest.version}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* 当前 Artifact 标题、版本胶囊与操作栏（无嵌套外框，与下方预览舞台一体衔接） */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/70 bg-card/90 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Badge
              variant="secondary"
              className="shrink-0 bg-primary/10 text-[10.5px] font-semibold text-accent-foreground dark:bg-primary/15"
            >
              {getArtifactKindLabel(activeArtifact.kind)}
            </Badge>
            <span className="truncate text-xs font-semibold text-foreground" title={activeArtifact.title}>
              {activeArtifact.title}
            </span>
          </div>

          {/* 版本 pill 切换器 v1 / v2 / v3 */}
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Artifact 版本">
            {activeGroup.versions.map((ver) => {
              const isCurrent = ver.id === activeArtifact.id;
              return (
                <button
                  key={ver.id}
                  type="button"
                  onClick={() => setActiveArtifact(ver.id)}
                  className={cn(
                    'claw-press cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    isCurrent
                      ? 'bg-primary font-semibold text-primary-foreground shadow-2xs'
                      : 'bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground',
                  )}
                >
                  v{ver.version}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          {/* Preview ↔ Code 切换 */}
          <div
            className="relative inline-grid grid-cols-2 items-center rounded-md border bg-muted/60 p-0.5"
            role="group"
            aria-label="预览模式切换"
          >
            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded bg-background shadow-2xs transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                viewMode === 'code' ? 'translate-x-full' : 'translate-x-0',
              )}
            />
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className={cn(
                'claw-press relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors duration-180',
                viewMode === 'preview'
                  ? 'text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <EyeIcon className="size-3" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('code')}
              className={cn(
                'claw-press relative z-10 inline-flex cursor-pointer items-center justify-center gap-1 rounded px-2 py-0.5 text-[11.5px] font-medium transition-colors duration-180',
                viewMode === 'code'
                  ? 'text-accent-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Code2Icon className="size-3" />
              <span>Code</span>
            </button>
          </div>

          {/* 工具栏：复制 / 下载 / 删除 */}
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="claw-press h-7 gap-1 px-2 text-xs"
              onClick={handleCopy}
              title="复制内容"
            >
              {copied ? <CheckIcon className="size-3.5 text-emerald-500" /> : <CopyIcon className="size-3.5" />}
              <span>{copied ? '已复制' : '复制'}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="claw-press h-7 gap-1 px-2 text-xs"
              onClick={handleDownload}
              title="下载文件"
            >
              <DownloadIcon className="size-3.5" />
              <span>下载</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="claw-press size-7 text-muted-foreground hover:text-destructive"
              onClick={handleDelete}
              disabled={deleting}
              aria-label="删除 Artifact"
              title="删除 Artifact"
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* 主渲染区 */}
      <div
        key={`${activeArtifact.id}:${viewMode}`}
        className="claw-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {viewMode === 'code' ? (
          <CodeArtifactView content={activeArtifact.content} language={activeArtifact.language} />
        ) : (
          renderArtifactPreviewBody(activeArtifact, isDark)
        )}
      </div>
    </div>
  );
}
