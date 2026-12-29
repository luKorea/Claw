import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3Icon,
  BookOpenIcon,
  BotIcon,
  BrainCircuitIcon,
  ClockIcon,
  Columns3Icon,
  CornerDownLeftIcon,
  FilmIcon,
  FolderGit2Icon,
  ImageIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  Minimize2Icon,
  MoonIcon,
  PanelRightIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  WrenchIcon,
  ZapIcon,
} from 'lucide-react';

import { useConversations } from '@/hooks/useConversations';
import { cancelActiveChatStream, useChat } from '@/hooks/useChat';
import { useAgentsStore } from '@/stores/agents';
import { useChatStore } from '@/stores/chat';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMediaStore } from '@/stores/media';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import { searchMessages } from '@/lib/workstation';
import { cn } from '@/lib/utils';
import type { MessageSearchHit, SettingsTab } from '@/types/workstation';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface CommandPaletteProps {
  onOpenSettings: (tab?: SettingsTab) => void;
}

interface PaletteEntry {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  badge?: string;
  shortcut?: string;
  icon: typeof SearchIcon;
  keywords: string;
  onSelect: () => void | Promise<void>;
}

/**
 * 全局 ⌘+K 命令与全文搜索面板（Radix Dialog）
 */
export function CommandPalette({ onOpenSettings }: CommandPaletteProps) {
  const open = useWorkstationStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkstationStore((s) => s.setCommandPaletteOpen);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const toggleRightCanvas = useWorkstationStore((s) => s.toggleRightCanvas);
  const setSpotlightPreviewOpen = useWorkstationStore(
    (s) => s.setSpotlightPreviewOpen,
  );

  const conv = useConversations();
  const { compactConversation } = useChat();
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const setActiveWorkspace = useWorkspacesStore((s) => s.setActiveWorkspace);
  const agents = useAgentsStore((s) => s.profiles);
  const activeProfileId = useAgentsStore((s) => s.activeProfileId);
  const setActiveProfile = useAgentsStore((s) => s.setActiveProfile);
  const skills = useSkillsStore((s) => s.skills);
  const selectedSkillNames = useSkillsStore((s) => s.selectedSkillNames);
  const toggleSkill = useSkillsStore((s) => s.toggleSkill);
  const knowledgeBases = useKnowledgeStore((s) => s.knowledgeBases);
  const theme = useSettingsStore((s) => s.theme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return true;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  useEffect(() => {
    if (theme !== 'system') return;
    const sync = () => {
      const domDark =
        typeof document !== 'undefined' &&
        document.documentElement.classList.contains('dark');
      const mediaDark =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
          : false;
      setSystemPrefersDark(domDark || mediaDark);
    };
    sync();
    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    if (mq && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
    }
    let observer: MutationObserver | null = null;
    if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    return () => {
      if (mq && typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', sync);
      }
      observer?.disconnect();
    };
  }, [theme, open]);

  const isEffectiveDark =
    theme === 'dark' ? true : theme === 'light' ? false : systemPrefersDark;

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [messageHits, setMessageHits] = useState<MessageSearchHit[]>([]);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const scrollOnSelectRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setSelectedIndex(0);
      setMessageHits([]);
      setSearchingMessages(false);
      return;
    }
    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => clearTimeout(focusTimer);
  }, [open]);

  // Debounced 全文消息检索
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setMessageHits([]);
      setSearchingMessages(false);
      return;
    }

    let cancelled = false;
    setSearchingMessages(true);
    const timer = setTimeout(() => {
      void searchMessages(trimmed, 8)
        .then((hits) => {
          if (!cancelled) {
            setMessageHits(hits);
            setSearchingMessages(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMessageHits([]);
            setSearchingMessages(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const closeAndRun = useCallback(
    (action: () => void | Promise<void>) => {
      setOpen(false);
      void action();
    },
    [setOpen],
  );

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLocaleLowerCase();
    const matches = (text: string) =>
      !q || text.toLocaleLowerCase().includes(q);

    const quickActions: PaletteEntry[] = [
      {
        id: 'action-new-chat',
        group: '快速操作',
        label: '新建对话',
        subtitle: '在当前工作区开启新会话',
        shortcut: '⌘N',
        icon: MessageSquarePlusIcon,
        keywords: 'new chat 新建 会话 对话',
        onSelect: async () => {
          if (useChatStore.getState().isStreaming) {
            cancelActiveChatStream();
          }
          setActiveNavView('chat');
          await conv.createNew({
            workspaceId: activeWorkspaceId,
            agentProfileId: activeProfileId,
          });
        },
      },
      {
        id: 'action-open-image-studio',
        group: '快速操作',
        label: '打开 AI 生图工坊',
        subtitle: '文生图 / 图生图 · 多模型视觉创作画廊',
        icon: ImageIcon,
        keywords: 'image media studio draw paint t2i i2i 生图 绘画 图像 视觉 创作',
        onSelect: () => {
          useMediaStore.getState().setActiveTab('image');
          setActiveNavView('media');
        },
      },
      {
        id: 'action-open-video-studio',
        group: '快速操作',
        label: '打开 AI 生视频工坊',
        subtitle: '文生视频 / 首尾帧图生视频导演台与渲染队列',
        icon: FilmIcon,
        keywords: 'video media studio film movie t2v i2v 生视频 视频 导演 视觉 创作',
        onSelect: () => {
          useMediaStore.getState().setActiveTab('video');
          setActiveNavView('media');
        },
      },
      {
        id: 'action-toggle-canvas',
        group: '快速操作',
        label: '切换右侧工作画布',
        subtitle: 'Artifacts / Files / Diff & 回滚 / Terminal',
        shortcut: '⌘⇧L',
        icon: PanelRightIcon,
        keywords: 'canvas artifacts files diff terminal 画布 终端',
        onSelect: () => {
          setActiveNavView('chat');
          toggleRightCanvas();
        },
      },
      {
        id: 'action-spotlight',
        group: '快速操作',
        label: '打开快问浮窗 Spotlight',
        subtitle: '全局轻量提问与剪贴板速查',
        shortcut: '⌘⇧P',
        icon: ZapIcon,
        keywords: 'spotlight quick ask 快问 浮窗',
        onSelect: () => setSpotlightPreviewOpen(true),
      },
      {
        id: 'action-compact',
        group: '快速操作',
        label: '压缩当前上下文 (/compact)',
        subtitle: '提炼当前对话摘要并释放上下文窗口',
        icon: Minimize2Icon,
        keywords: 'compact context 压缩 上下文',
        onSelect: () => {
          setActiveNavView('chat');
          void compactConversation();
        },
      },
      {
        id: 'action-nav-chat',
        group: '快速操作',
        label: '切换到对话工作台',
        icon: MessageSquareIcon,
        keywords: 'chat 对话 工作台',
        onSelect: () => setActiveNavView('chat'),
      },
      {
        id: 'action-nav-arena',
        group: '快速操作',
        label: '切换到多模型 Arena',
        subtitle: '并排对比 2–4 个模型回答、耗时与成本',
        icon: Columns3Icon,
        keywords: 'arena multi model 对比 竞技场',
        onSelect: () => setActiveNavView('arena'),
      },
      {
        id: 'action-nav-agents',
        group: '快速操作',
        label: '切换到 Agent 与 Skills 工作台',
        subtitle: '管理自定义 Agent 角色与原生 SKILL.md',
        icon: BotIcon,
        keywords: 'agents skills 角色 技能',
        onSelect: () => setActiveNavView('agents'),
      },
      {
        id: 'action-nav-kb',
        group: '快速操作',
        label: '切换到本地知识库',
        subtitle: 'SQLite FTS5 + 混合检索知识库管理',
        icon: BookOpenIcon,
        keywords: 'knowledge base rag 知识库 检索',
        onSelect: () => setActiveNavView('knowledge'),
      },
      {
        id: 'action-nav-memories',
        group: '快速操作',
        label: '切换到长期记忆中心',
        icon: BrainCircuitIcon,
        keywords: 'memory memories 记忆 长期',
        onSelect: () => setActiveNavView('memories'),
      },
      {
        id: 'action-nav-automations',
        group: '快速操作',
        label: '切换到定时自动化',
        icon: ClockIcon,
        keywords: 'automations cron 定时 自动化',
        onSelect: () => setActiveNavView('automations'),
      },
      {
        id: 'action-nav-analytics',
        group: '快速操作',
        label: '切换到用量与成本分析',
        icon: BarChart3Icon,
        keywords: 'analytics usage cost token 用量 成本 统计',
        onSelect: () => setActiveNavView('analytics'),
      },
      {
        id: 'action-theme',
        group: '快速操作',
        label: isEffectiveDark ? '切换到浅色主题' : '切换到深色主题',
        icon: isEffectiveDark ? SunIcon : MoonIcon,
        keywords: 'theme dark light 主题 深色 浅色',
        onSelect: () => setTheme(isEffectiveDark ? 'light' : 'dark'),
      },
      {
        id: 'action-settings',
        group: '快速操作',
        label: '打开设置',
        subtitle: '模型服务 / 默认模型 / 提示词 / 工具与 MCP',
        shortcut: '⌘,',
        icon: SettingsIcon,
        keywords: 'settings api key mcp config 设置 配置',
        onSelect: () => onOpenSettings('providers'),
      },
    ].filter((item) => matches(`${item.label} ${item.subtitle ?? ''} ${item.keywords}`));

    const historyEntries: PaletteEntry[] = messageHits.map((hit) => ({
      id: `hit-${hit.messageId}`,
      group: '历史消息全文检索',
      label: hit.conversationTitle || '未命名会话',
      subtitle: hit.snippet,
      badge: hit.role === 'user' ? '我' : '助手',
      icon: SearchIcon,
      keywords: hit.snippet,
      onSelect: async () => {
        if (useChatStore.getState().isStreaming) {
          cancelActiveChatStream();
        }
        setActiveNavView('chat');
        await conv.selectConversation(hit.conversationId);
      },
    }));

    const conversationEntries: PaletteEntry[] = (conv.list ?? [])
      .filter((c) => matches(`${c.title} ${c.model}`))
      .slice(0, 8)
      .map((c) => ({
        id: `conv-${c.id}`,
        group: '会话',
        label: c.title,
        subtitle: c.model,
        badge: c.pinned === 1 ? '已置顶' : undefined,
        icon: MessageSquareIcon,
        keywords: `${c.title} ${c.model}`,
        onSelect: async () => {
          if (useChatStore.getState().isStreaming) {
            cancelActiveChatStream();
          }
          setActiveNavView('chat');
          await conv.selectConversation(c.id);
        },
      }));

    const workspaceEntries: PaletteEntry[] = workspaces
      .filter((ws) => matches(`${ws.name} ${ws.rootPath}`))
      .slice(0, 6)
      .map((ws) => ({
        id: `ws-${ws.id}`,
        group: '工作区',
        label: ws.name,
        subtitle: ws.rootPath,
        badge: ws.id === activeWorkspaceId ? '当前' : undefined,
        icon: FolderGit2Icon,
        keywords: `${ws.name} ${ws.rootPath}`,
        onSelect: async () => {
          await setActiveWorkspace(ws.id);
          setActiveNavView('chat');
        },
      }));

    const agentEntries: PaletteEntry[] = agents
      .filter((a) => matches(`${a.name} ${a.description}`))
      .slice(0, 6)
      .map((agent) => ({
        id: `agent-${agent.id}`,
        group: 'Agent 角色',
        label: agent.name,
        subtitle: agent.description,
        badge: agent.id === activeProfileId ? '已启用' : undefined,
        icon: BotIcon,
        keywords: `${agent.name} ${agent.description}`,
        onSelect: async () => {
          setActiveProfile(agent.id);
          if (conv.current) {
            await conv.update({
              id: conv.current.id,
              agent_profile_id: agent.id,
            });
          }
          setActiveNavView('chat');
        },
      }));

    const skillEntries: PaletteEntry[] = skills
      .filter((sk) => matches(`${sk.name} ${sk.description} ${sk.source}`))
      .slice(0, 6)
      .map((sk) => {
        const active = selectedSkillNames.includes(sk.name);
        return {
          id: `skill-${sk.id}`,
          group: '本地 Skills',
          label: `/skill:${sk.name}`,
          subtitle: sk.description,
          badge: active ? '已挂载' : sk.source,
          icon: WrenchIcon,
          keywords: `${sk.name} ${sk.description}`,
          onSelect: () => {
            toggleSkill(sk.name);
            setActiveNavView('chat');
          },
        };
      });

    const kbEntries: PaletteEntry[] = knowledgeBases
      .filter((kb) => matches(`${kb.name} ${kb.description}`))
      .slice(0, 5)
      .map((kb) => ({
        id: `kb-${kb.id}`,
        group: '本地知识库',
        label: kb.name,
        subtitle: kb.description || `${kb.documentCount ?? 0} 篇文档`,
        badge:
          kb.chunkCount !== undefined ? `${kb.chunkCount} chunks` : undefined,
        icon: BookOpenIcon,
        keywords: `${kb.name} ${kb.description}`,
        onSelect: () => setActiveNavView('knowledge'),
      }));

    return q
      ? [
          ...historyEntries,
          ...conversationEntries,
          ...workspaceEntries,
          ...agentEntries,
          ...skillEntries,
          ...kbEntries,
          ...quickActions,
        ]
      : [
          ...quickActions.slice(0, 7),
          ...conversationEntries.slice(0, 5),
          ...workspaceEntries.slice(0, 3),
          ...agentEntries.slice(0, 3),
          ...skillEntries.slice(0, 3),
          ...kbEntries.slice(0, 2),
        ];
  }, [
    activeProfileId,
    activeWorkspaceId,
    agents,
    compactConversation,
    conv,
    knowledgeBases,
    messageHits,
    onOpenSettings,
    query,
    selectedSkillNames,
    setActiveNavView,
    setActiveProfile,
    setActiveWorkspace,
    setSpotlightPreviewOpen,
    setTheme,
    skills,
    isEffectiveDark,
    toggleRightCanvas,
    toggleSkill,
    workspaces,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query, entries.length]);

  useEffect(() => {
    if (!scrollOnSelectRef.current) return;
    scrollOnSelectRef.current = false;
    optionRefs.current[selectedIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedIndex]);

  const groupedEntries = useMemo(() => {
    const groups: Array<{ name: string; items: Array<{ entry: PaletteEntry; flatIndex: number }> }> = [];
    const map = new Map<string, Array<{ entry: PaletteEntry; flatIndex: number }>>();
    entries.forEach((entry, idx) => {
      let list = map.get(entry.group);
      if (!list) {
        list = [];
        map.set(entry.group, list);
        groups.push({ name: entry.group, items: list });
      }
      list.push({ entry, flatIndex: idx });
    });
    return groups;
  }, [entries]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (entries.length > 0) {
        scrollOnSelectRef.current = true;
        setSelectedIndex((prev) => (prev + 1) % entries.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (entries.length > 0) {
        scrollOnSelectRef.current = true;
        setSelectedIndex((prev) => (prev - 1 + entries.length) % entries.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = entries[selectedIndex];
      if (target) {
        closeAndRun(target.onSelect);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        aria-label="全局命令与搜索面板"
        data-testid="command-palette"
        className="top-[18%] max-w-2xl translate-y-0 gap-0 overflow-hidden p-0 shadow-2xl [&>button]:hidden"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>全局命令与搜索面板</DialogTitle>
          <DialogDescription>
            搜索历史消息、会话、工作区、Agent、Skills、知识库或执行快捷命令。
          </DialogDescription>
        </DialogHeader>

        {/* 顶部搜索框 */}
        <div className="flex items-center gap-2.5 border-b px-4 py-3">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="搜索历史消息、会话、工作区、Agent、Skills 或输入命令…"
            className="flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            autoComplete="off"
          />
          {searchingMessages && (
            <span className="text-[11px] text-muted-foreground">检索中…</span>
          )}
          <kbd className="kbd-chip">Esc</kbd>
        </div>

        {/* 分组结果列表 */}
        <div
          role="listbox"
          aria-label="命令结果"
          className="max-h-[420px] overflow-y-auto p-2"
        >
          {groupedEntries.length === 0 ? (
            <div className="claw-panel-enter flex flex-col items-center justify-center py-12 text-center text-sm text-muted-foreground">
              <SearchIcon className="mb-2 size-5 opacity-40" />
              <span>没有找到与「{query}」匹配的命令或历史内容</span>
            </div>
          ) : (
            <div className="space-y-3">
              {groupedEntries.map((group) => (
                <div key={group.name} className="claw-panel-enter">
                  <div className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                    {group.name}
                  </div>
                  <div className="space-y-0.5">
                    {group.items.map(({ entry, flatIndex }) => {
                      const Icon = entry.icon;
                      const active = flatIndex === selectedIndex;
                      return (
                        <button
                          key={entry.id}
                          ref={(el) => {
                            optionRefs.current[flatIndex] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onMouseMove={() => {
                            if (selectedIndex !== flatIndex) {
                              setSelectedIndex(flatIndex);
                            }
                          }}
                          onClick={() => closeAndRun(entry.onSelect)}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm transition-colors duration-120 ease-out',
                            active
                              ? 'bg-accent text-accent-foreground'
                              : 'text-foreground',
                          )}
                        >
                          <Icon
                            className={cn(
                              'size-4 shrink-0 transition-colors duration-120 ease-out',
                              active ? 'text-primary' : 'text-muted-foreground',
                            )}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{entry.label}</div>
                            {entry.subtitle && (
                              <div
                                className={cn(
                                  'truncate text-xs',
                                  active
                                    ? 'text-accent-foreground/80'
                                    : 'text-muted-foreground',
                                )}
                              >
                                {entry.subtitle}
                              </div>
                            )}
                          </div>
                          {entry.badge && (
                            <span
                              className={cn(
                                'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium',
                                active
                                  ? 'bg-primary/15 text-accent-foreground ring-1 ring-primary/25 dark:bg-primary/22 dark:ring-primary/35'
                                  : 'bg-muted text-muted-foreground ring-1 ring-border/60',
                              )}
                            >
                              {entry.badge}
                            </span>
                          )}
                          {entry.shortcut && (
                            <kbd className="kbd-chip shrink-0">{entry.shortcut}</kbd>
                          )}
                          {active && !entry.shortcut && (
                            <CornerDownLeftIcon className="claw-panel-enter size-3.5 shrink-0 text-primary/70" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 底部键盘引导 */}
        <div className="flex items-center justify-between border-t bg-surface-subtle px-4 py-2 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd-chip">↑</kbd>
              <kbd className="kbd-chip">↓</kbd>
              选择
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="kbd-chip">↵</kbd>
              执行
            </span>
          </div>
          <span className="tabular-nums">共 {entries.length} 项</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
