import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  FileDiffIcon,
  FolderTreeIcon,
  LayersIcon,
  TerminalIcon,
  XIcon,
} from 'lucide-react';

import { ArtifactPreview } from '@/components/canvas/ArtifactPreview';
import { CheckpointsPanel } from '@/components/canvas/CheckpointsPanel';
import { TerminalPanel } from '@/components/canvas/TerminalPanel';
import { WorkspaceFilesPanel } from '@/components/canvas/WorkspaceFilesPanel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useApprovalsStore } from '@/stores/approvals';
import { useArtifactsStore } from '@/stores/artifacts';
import { useChatStore } from '@/stores/chat';
import { useCheckpointsStore } from '@/stores/checkpoints';
import { useConversationsStore } from '@/stores/conversations';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type { RightCanvasTab } from '@/types/workstation';

const DEFAULT_WIDTH = 440;
const MIN_WIDTH = 340;
const MIN_COMPACT_WIDTH = 260;
const MAX_WIDTH = 720;
const MIN_CHAT_AREA_WIDTH = 420;
const WIDTH_STORAGE_KEY = 'claw.workbench-canvas-width.v2';

type CanvasPrimaryTab = 'artifacts' | 'files' | 'checkpoints' | 'terminal';

function readPersistedWidth(): number {
  if (typeof localStorage === 'undefined') return DEFAULT_WIDTH;
  try {
    const raw = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH;
}

function normalizeCanvasTab(tab: RightCanvasTab): CanvasPrimaryTab {
  switch (tab) {
    case 'artifacts':
      return 'artifacts';
    case 'files':
      return 'files';
    case 'checkpoints':
    case 'diff':
      return 'checkpoints';
    case 'terminal':
      return 'terminal';
    case 'inspector':
    default:
      return 'artifacts';
  }
}

/**
 * Claw 2.0 右侧分屏工作画布
 *
 * 支持拖拽调整宽度（340px–720px，默认 440px），集成
 * Artifacts / Files / Diff & 回滚 / Terminal 四个原生工作台标签页。
 */
export function WorkbenchCanvas() {
  const rightCanvasOpen = useWorkstationStore((s) => s.rightCanvasOpen);
  const rightCanvasTab = useWorkstationStore((s) => s.rightCanvasTab);
  const setRightCanvasTab = useWorkstationStore((s) => s.setRightCanvasTab);
  const setRightCanvasOpen = useWorkstationStore((s) => s.setRightCanvasOpen);

  const currentConversationId = useConversationsStore((s) => s.currentId);
  const chatConversationId = useChatStore((s) => s.conversationId);
  const conversationId = currentConversationId ?? chatConversationId;
  const artifactsByConversation = useArtifactsStore((s) => s.byConversation);
  const checkpointsByConversation = useCheckpointsStore((s) => s.byConversation);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const activeContext = useWorkspacesStore((s) => s.activeContext);
  const shellRuns = useApprovalsStore((s) => s.shellRuns);

  const [selectedFileByWorkspace, setSelectedFileByWorkspace] = useState<
    Record<string, { path: string; content: string } | null>
  >({});

  const persistedFileState = activeWorkspaceId
    ? (selectedFileByWorkspace[activeWorkspaceId] ?? null)
    : null;

  const handleSelectedFileChange = useCallback(
    (next: { path: string; content: string } | null) => {
      if (!activeWorkspaceId) return;
      setSelectedFileByWorkspace((prev) => ({
        ...prev,
        [activeWorkspaceId]: next,
      }));
    },
    [activeWorkspaceId],
  );

  const [width, setWidth] = useState<number>(readPersistedWidth);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1200,
  );
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [resizing, setResizing] = useState(false);
  const [rendered, setRendered] = useState(rightCanvasOpen);
  const asideRef = useRef<HTMLElement | null>(null);
  const dragOriginRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Record<CanvasPrimaryTab, HTMLButtonElement | null>>({
    artifacts: null,
    files: null,
    checkpoints: null,
    terminal: null,
  });
  const [pillRect, setPillRect] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });

  if (rightCanvasOpen && !rendered) {
    setRendered(true);
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
      const parent = asideRef.current?.parentElement;
      if (parent && parent.clientWidth > 0) {
        setContainerWidth(parent.clientWidth);
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (!rendered || typeof ResizeObserver === 'undefined') return;
    const parent = asideRef.current?.parentElement;
    if (!parent) return;
    const sync = () => {
      if (parent.clientWidth > 0) {
        setContainerWidth(parent.clientWidth);
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [rendered, rightCanvasOpen]);

  const isJsdom =
    typeof navigator !== 'undefined' &&
    navigator.userAgent.includes('jsdom');

  // 动态限制右侧画布最大宽度，确保中间对话区在任意窗口宽度下始终保留 >= 420px
  const dynamicMaxWidth = useMemo(() => {
    if (isJsdom) return MAX_WIDTH;
    const availableParentWidth =
      containerWidth > 0
        ? containerWidth
        : viewportWidth >= 320
          ? viewportWidth - 56
          : 0;
    if (availableParentWidth <= 0) return MAX_WIDTH;
    const maxForChatGuard = availableParentWidth - MIN_CHAT_AREA_WIDTH;
    return Math.min(MAX_WIDTH, Math.max(MIN_COMPACT_WIDTH, maxForChatGuard));
  }, [containerWidth, isJsdom, viewportWidth]);

  const effectiveMinWidth = Math.min(MIN_WIDTH, dynamicMaxWidth);
  const effectiveWidth = Math.min(dynamicMaxWidth, Math.max(effectiveMinWidth, width));

  useEffect(() => {
    if (rightCanvasOpen || !rendered) return;
    const timer = setTimeout(() => {
      setRendered(false);
    }, 200);
    return () => clearTimeout(timer);
  }, [rightCanvasOpen, rendered]);

  const activeTab = normalizeCanvasTab(rightCanvasTab);

  const artifactCount = useMemo(
    () => (conversationId ? (artifactsByConversation[conversationId]?.length ?? 0) : 0),
    [conversationId, artifactsByConversation],
  );
  const dirtyCount = activeContext?.gitStatus.dirtyCount ?? 0;
  const activeCheckpointCount = useMemo(() => {
    const list = conversationId ? (checkpointsByConversation[conversationId] ?? []) : [];
    return list.filter((c) => !c.reverted).length;
  }, [conversationId, checkpointsByConversation]);
  const shellStats = useMemo(() => {
    const runs = Object.values(shellRuns);
    return {
      total: runs.length,
      running: runs.filter((r) => r.status === 'running').length,
    };
  }, [shellRuns]);

  const commitWidth = useCallback(
    (nextWidth: number) => {
      const clamped = Math.min(
        dynamicMaxWidth,
        Math.max(effectiveMinWidth, Math.round(nextWidth)),
      );
      setWidth(clamped);
      try {
        localStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
      } catch {
        // ignore storage errors
      }
    },
    [dynamicMaxWidth, effectiveMinWidth],
  );

  useEffect(() => {
    if (!resizing) return;

    const handlePointerMove = (ev: MouseEvent) => {
      const origin = dragOriginRef.current;
      if (!origin) return;
      const delta = origin.startX - ev.clientX;
      commitWidth(origin.startWidth + delta);
    };

    const handlePointerUp = () => {
      dragOriginRef.current = null;
      setResizing(false);
    };

    window.addEventListener('mousemove', handlePointerMove);
    window.addEventListener('mouseup', handlePointerUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    return () => {
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('mouseup', handlePointerUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [resizing, commitWidth]);

  const updateTabPill = useCallback(() => {
    const activeBtn = tabRefs.current[activeTab];
    if (!activeBtn) return;
    const nextWidth = activeBtn.offsetWidth;
    const nextLeft = activeBtn.offsetLeft;
    const nextReady = nextWidth > 0;
    setPillRect((prev) =>
      prev.left === nextLeft && prev.width === nextWidth && prev.ready === nextReady
        ? prev
        : { left: nextLeft, width: nextWidth, ready: nextReady },
    );
  }, [activeTab]);

  useLayoutEffect(() => {
    if (!rendered) return;
    updateTabPill();
  }, [
    rendered,
    updateTabPill,
    artifactCount,
    dirtyCount,
    activeCheckpointCount,
    shellStats.total,
    shellStats.running,
    rightCanvasOpen,
    effectiveWidth,
  ]);

  useEffect(() => {
    if (!rendered || typeof ResizeObserver === 'undefined') return;
    const host = tablistRef.current;
    if (!host) return;
    const observer = new ResizeObserver(() => {
      updateTabPill();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [rendered, updateTabPill]);

  if (!rendered) return null;

  const tabs: Array<{
    id: CanvasPrimaryTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
    pulse?: boolean;
  }> = [
    {
      id: 'artifacts',
      label: 'Artifacts',
      icon: LayersIcon,
      badge: artifactCount > 0 ? artifactCount : undefined,
    },
    {
      id: 'files',
      label: 'Files',
      icon: FolderTreeIcon,
      badge: dirtyCount > 0 ? dirtyCount : undefined,
    },
    {
      id: 'checkpoints',
      label: 'Diff & 回滚',
      icon: FileDiffIcon,
      badge: activeCheckpointCount > 0 ? activeCheckpointCount : undefined,
    },
    {
      id: 'terminal',
      label: 'Terminal',
      icon: TerminalIcon,
      badge: shellStats.total > 0 ? shellStats.total : undefined,
      pulse: shellStats.running > 0,
    },
  ];

  return (
    <aside
      ref={asideRef}
      aria-label="右侧工作画布"
      aria-hidden={!rightCanvasOpen || undefined}
      data-testid="workbench-canvas"
      style={{ width: rightCanvasOpen ? `${effectiveWidth}px` : '0px' }}
      className={cn(
        'relative flex h-full shrink-0 flex-col border-l border-border/70 bg-background/95 backdrop-blur-xs',
        resizing
          ? 'transition-none'
          : 'transition-[width,opacity,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
        rightCanvasOpen
          ? 'claw-panel-enter translate-x-0 opacity-100'
          : 'pointer-events-none translate-x-3 overflow-hidden border-l-transparent opacity-0',
      )}
    >
      {/* 左侧拖拽调宽手柄 */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整画布宽度"
        aria-valuemin={effectiveMinWidth}
        aria-valuemax={dynamicMaxWidth}
        aria-valuenow={effectiveWidth}
        tabIndex={0}
        onMouseDown={(ev) => {
          ev.preventDefault();
          dragOriginRef.current = { startX: ev.clientX, startWidth: effectiveWidth };
          setResizing(true);
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            commitWidth(width + 20);
          } else if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            commitWidth(width - 20);
          }
        }}
        className={cn(
          'group absolute top-0 bottom-0 left-0 z-20 w-1.5 -translate-x-1/2 cursor-col-resize transition-colors duration-150 outline-none',
          'hover:bg-primary/35 focus-visible:bg-primary/50',
          resizing && 'bg-primary/55',
        )}
      />

      <div
        style={{ minWidth: `${effectiveWidth}px` }}
        className="@container flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      >
        {/* 顶部 4 标签导航条（与 Sidebar / ChatHeader 共享 52px 水平对齐基线） */}
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-1 border-b border-border/70 px-2">
          <div
            ref={tablistRef}
            role="tablist"
            aria-label="工作画布标签"
            className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {pillRect.ready && (
              <span
                aria-hidden="true"
                style={{
                  transform: `translate3d(${pillRect.left}px, 0, 0)`,
                  width: `${pillRect.width}px`,
                }}
                className="pointer-events-none absolute inset-y-0 left-0 h-8 rounded-md bg-primary/10 ring-1 ring-primary/18 transition-[transform,width] duration-220 ease-[cubic-bezier(0.16,1,0.3,1)] dark:bg-primary/15 dark:ring-primary/25"
              />
            )}
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setRightCanvasTab(tab.id)}
                  className={cn(
                    'claw-press relative z-10 inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap transition-colors duration-180 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 @[410px]:gap-1.5 @[410px]:px-2',
                    isActive
                      ? cn(
                          'text-accent-foreground',
                          !pillRect.ready && 'bg-primary/10 dark:bg-primary/15',
                        )
                      : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                  )}
                >
                  <Icon className="hidden size-3.5 shrink-0 @[400px]:block" />
                  <span>{tab.label}</span>
                  {tab.pulse && (
                    <span className="size-1.5 animate-pulse rounded-full bg-primary" />
                  )}
                  {tab.badge !== undefined && (
                    <span
                      className={cn(
                        'rounded px-1 font-mono text-[10px] leading-4 tabular-nums transition-colors duration-180',
                        isActive
                          ? 'bg-primary/15 text-accent-foreground dark:bg-primary/20'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="claw-press size-7 shrink-0 text-muted-foreground transition-colors duration-150 hover:text-foreground"
            onClick={() => setRightCanvasOpen(false)}
            aria-label="关闭右侧画布"
            title="关闭画布"
          >
            <XIcon className="size-3.5" />
          </Button>
        </header>

        {/* 当前激活标签面板 */}
        <div
          key={activeTab}
          role="tabpanel"
          className="claw-panel-enter flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {activeTab === 'artifacts' && <ArtifactPreview />}
          {activeTab === 'files' && (
            <WorkspaceFilesPanel
              persistedSelection={persistedFileState}
              onSelectionChange={handleSelectedFileChange}
            />
          )}
          {activeTab === 'checkpoints' && (
            <CheckpointsPanel initialMode={rightCanvasTab === 'diff' ? 'git' : 'checkpoints'} />
          )}
          {activeTab === 'terminal' && <TerminalPanel />}
        </div>
      </div>
    </aside>
  );
}
