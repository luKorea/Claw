import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  BookOpenIcon,
  Columns3Icon,
  DownloadIcon,
  FileCode2Icon,
  GitBranchIcon,
  GlobeIcon,
  MessageSquarePlusIcon,
  Minimize2Icon,
  PlugIcon,
  WrenchIcon,
} from 'lucide-react';

import { listMcpResources, readMcpResource } from '@/lib/mcp';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { uuid } from '@/lib/utils';
import { getGitDiff, getGitStatus, webFetch } from '@/lib/workstation';
import type { McpServer } from '@/types/mcp';
import type {
  ContextMention,
  FileTreeNode,
  KnowledgeBase,
  McpResource,
  SkillSummary,
  Workspace,
  WorkstationNavView,
} from '@/types/workstation';

import {
  detectAtTrigger,
  exportConversationMarkdown,
  flattenFiles,
} from './attachments';
import type { MentionOption, SlashOption } from './types';

interface UseComposerPopoversOptions {
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  activeWorkspace: Workspace | null;
  activeWorkspaceId: string | null;
  fileTree: readonly FileTreeNode[];
  knowledgeBases: readonly KnowledgeBase[];
  selectedKbIds: readonly string[];
  toggleSelectedKb: (id: string) => void;
  skills: readonly SkillSummary[];
  selectedSkillNames: readonly string[];
  toggleSkill: (name: string) => void;
  mcpServers: readonly McpServer[];
  currentTitle?: string;
  addMention: (mention: ContextMention) => void;
  compactConversation: (instructions?: string) => Promise<void>;
  createNew: (opts?: { workspaceId?: string | null }) => Promise<unknown>;
  setActiveNavView: (view: WorkstationNavView) => void;
  showToast: (message: string) => void;
  onOpenUrlInput: () => void;
  onClearDraft: () => void;
}

export interface UseComposerPopoversResult {
  isAtOpen: boolean;
  isSlashOpen: boolean;
  mentionOptions: MentionOption[];
  slashOptions: SlashOption[];
  activePopoverCount: number;
  popoverIndex: number;
  setPopoverIndex: Dispatch<SetStateAction<number>>;
  popoverOptionRefs: MutableRefObject<Record<number, HTMLButtonElement | null>>;
  shouldScrollPopoverRef: MutableRefObject<boolean>;
  stripAtTrigger: () => void;
}

/**
 * Manages live `@` context mention suggestions, `/` slash commands, MCP resource discovery,
 * and keyboard navigation index state for the chat composer.
 */
export function useComposerPopovers({
  text,
  setText,
  activeWorkspace,
  activeWorkspaceId,
  fileTree,
  knowledgeBases,
  selectedKbIds,
  toggleSelectedKb,
  skills,
  selectedSkillNames,
  toggleSkill,
  mcpServers,
  currentTitle,
  addMention,
  compactConversation,
  createNew,
  setActiveNavView,
  showToast,
  onOpenUrlInput,
  onClearDraft,
}: UseComposerPopoversOptions): UseComposerPopoversResult {
  const [mcpResources, setMcpResources] = useState<McpResource[]>([]);
  const [popoverIndex, setPopoverIndex] = useState(0);
  const popoverOptionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const shouldScrollPopoverRef = useRef(false);

  const atTrigger = useMemo(() => detectAtTrigger(text), [text]);
  const isSlashOpen = useMemo(
    () => text.startsWith('/') && !text.includes('\n'),
    [text],
  );
  const isAtOpen = atTrigger !== null && !isSlashOpen;

  useEffect(() => {
    if (!isAtOpen) return;
    const readyServers = mcpServers.filter(
      (s) => s.enabled && s.status.phase === 'ready',
    );
    if (readyServers.length === 0) {
      setMcpResources([]);
      return;
    }
    let cancelled = false;
    void Promise.all(
      readyServers.map((s) => listMcpResources(s.id).catch(() => [])),
    ).then((nested) => {
      if (!cancelled) setMcpResources(nested.flat());
    });
    return () => {
      cancelled = true;
    };
  }, [isAtOpen, mcpServers]);

  const stripAtTrigger = useCallback(() => {
    if (!atTrigger) return;
    setText((prev) => prev.slice(0, atTrigger.startIndex).trimEnd());
  }, [atTrigger, setText]);

  const flatWorkspaceFiles = useMemo(() => flattenFiles(fileTree), [fileTree]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!isAtOpen || !atTrigger) return [];
    const q = atTrigger.query.trim().toLocaleLowerCase();
    const matches = (target: string) =>
      !q || target.toLocaleLowerCase().includes(q);
    const items: MentionOption[] = [];

    if (activeWorkspace && matches('git diff 变更 status')) {
      items.push({
        id: 'mention-git',
        group: '工作区上下文',
        label: 'Git 变更',
        subtitle: `${activeWorkspace.name} 当前分支 diff`,
        icon: GitBranchIcon,
        onPick: async () => {
          stripAtTrigger();
          try {
            const [status, diff] = await Promise.all([
              getGitStatus(activeWorkspace.rootPath).catch(() => null),
              getGitDiff(activeWorkspace.rootPath).catch(() => ''),
            ]);
            addMention({
              id: `m_${uuid().slice(0, 8)}`,
              type: 'git',
              label: `Git 变更${status?.branch ? ` (${status.branch})` : ''}`,
              value: activeWorkspace.rootPath,
              content:
                diff.trim() ||
                `Branch: ${status?.branch ?? 'unknown'}, dirty files: ${status?.dirtyCount ?? 0}`,
            });
            showToast('已附加 @Git 变更上下文');
          } catch {
            showToast('读取 Git 变更失败');
          }
        },
      });
    }

    if (
      matches('url web 网页 https http') ||
      /^https?:\/\//i.test(atTrigger.query)
    ) {
      const directUrl = /^https?:\/\//i.test(atTrigger.query)
        ? atTrigger.query
        : '';
      items.push({
        id: 'mention-url',
        group: '工作区上下文',
        label: directUrl ? `抓取网页：${directUrl}` : '网页 URL',
        subtitle: '抓取网页正文转为 Markdown 注入上下文',
        icon: GlobeIcon,
        onPick: async () => {
          stripAtTrigger();
          if (directUrl) {
            try {
              const res = await webFetch(directUrl);
              addMention({
                id: `m_${uuid().slice(0, 8)}`,
                type: 'url',
                label: res.title || directUrl,
                value: res.finalUrl || directUrl,
                content: res.contentMarkdown,
              });
              showToast(`已抓取网页：${res.title || directUrl}`);
            } catch {
              showToast('网页抓取失败');
            }
          } else {
            onOpenUrlInput();
          }
        },
      });
    }

    const matchedFiles = flatWorkspaceFiles
      .filter((f) => matches(`${f.relativePath} ${f.name}`))
      .slice(0, 10);
    for (const file of matchedFiles) {
      items.push({
        id: `mention-file-${file.path}`,
        group: '工作区文件 (@文件)',
        label: file.relativePath,
        subtitle: file.path,
        icon: FileCode2Icon,
        onPick: async () => {
          stripAtTrigger();
          let content: string | undefined;
          try {
            const res = await tauriInvoke<{ content: string }>(
              'read_text_file',
              { path: file.path },
            );
            content = res.content;
          } catch {
            content = undefined;
          }
          addMention({
            id: `m_${uuid().slice(0, 8)}`,
            type: 'file',
            label: file.relativePath,
            value: file.path,
            content,
          });
          showToast(`已引用 @${file.relativePath}`);
        },
      });
    }

    for (const kb of knowledgeBases.filter((k) =>
      matches(`kb 知识库 ${k.name} ${k.description}`),
    )) {
      items.push({
        id: `mention-kb-${kb.id}`,
        group: '本地知识库 (@知识库)',
        label: kb.name,
        subtitle: kb.description || `${kb.documentCount ?? 0} 篇文档`,
        icon: BookOpenIcon,
        onPick: () => {
          stripAtTrigger();
          if (!selectedKbIds.includes(kb.id)) {
            toggleSelectedKb(kb.id);
          }
          addMention({
            id: `m_${uuid().slice(0, 8)}`,
            type: 'kb',
            label: `知识库: ${kb.name}`,
            value: kb.id,
          });
          showToast(`已绑定 @知识库 ${kb.name}`);
        },
      });
    }

    for (const res of mcpResources
      .filter((r) => matches(`mcp ${r.name} ${r.uri} ${r.serverName}`))
      .slice(0, 6)) {
      items.push({
        id: `mention-mcp-${res.serverId}-${res.uri}`,
        group: 'MCP 资源 (@MCP)',
        label: res.name,
        subtitle: `${res.serverName} · ${res.uri}`,
        icon: PlugIcon,
        onPick: async () => {
          stripAtTrigger();
          let content: string | undefined;
          try {
            const loaded = await readMcpResource(res.serverId, res.uri);
            content = loaded.text;
          } catch {
            content = undefined;
          }
          addMention({
            id: `m_${uuid().slice(0, 8)}`,
            type: 'mcp-resource',
            label: `${res.serverName}:${res.name}`,
            value: res.uri,
            content,
          });
          showToast(`已附加 MCP 资源 ${res.name}`);
        },
      });
    }

    return items;
  }, [
    activeWorkspace,
    addMention,
    atTrigger,
    flatWorkspaceFiles,
    isAtOpen,
    knowledgeBases,
    mcpResources,
    onOpenUrlInput,
    selectedKbIds,
    showToast,
    stripAtTrigger,
    toggleSelectedKb,
  ]);

  const slashOptions = useMemo<SlashOption[]>(() => {
    if (!isSlashOpen) return [];
    const raw = text.slice(1).trim();
    const cmdToken = raw.split(/\s+/)[0]?.toLocaleLowerCase() ?? '';

    const builtinCommands: SlashOption[] = [
      {
        id: 'slash-compact',
        command: '/compact',
        label: '/compact',
        description: '压缩当前对话历史并生成干净的交接摘要',
        badge: '上下文',
        icon: Minimize2Icon,
        onExecute: async (rest) => {
          setText('');
          try {
            await compactConversation(rest || undefined);
            showToast('已完成上下文压缩');
          } catch {
            showToast('上下文压缩失败');
          }
        },
      },
      {
        id: 'slash-arena',
        command: '/arena',
        label: '/arena',
        description: '切换到多模型 Arena 并排对比回答',
        badge: '对比',
        icon: Columns3Icon,
        onExecute: async (rest) => {
          setText('');
          if (rest) {
            const { useArenaStore } = await import('@/stores/arena');
            useArenaStore.getState().setPrompt(rest);
          }
          setActiveNavView('arena');
        },
      },
      {
        id: 'slash-clear',
        command: '/clear',
        label: '/clear',
        description: '清空当前上下文并开启全新对话',
        badge: '会话',
        icon: MessageSquarePlusIcon,
        onExecute: async () => {
          onClearDraft();
          await createNew({
            workspaceId: activeWorkspaceId,
          });
          showToast('已创建新会话');
        },
      },
      {
        id: 'slash-export',
        command: '/export',
        label: '/export',
        description: '导出当前完整对话为本地 Markdown 文件',
        badge: '导出',
        icon: DownloadIcon,
        onExecute: async () => {
          setText('');
          const status = await exportConversationMarkdown(
            currentTitle ?? 'claw-chat',
          );
          if (status === 'saved') {
            showToast('已导出 Markdown 文件');
          } else if (status === 'empty') {
            showToast('当前会话暂无可导出消息');
          }
        },
      },
    ];

    const skillCommands: SlashOption[] = skills.map((sk) => {
      const enabled = selectedSkillNames.includes(sk.name);
      return {
        id: `slash-skill-${sk.id}`,
        command: `/skill:${sk.name}`,
        label: `/skill:${sk.name}`,
        description: sk.description || `挂载本地 Skill (${sk.source})`,
        badge: enabled ? '已启用' : sk.source,
        icon: WrenchIcon,
        onExecute: () => {
          toggleSkill(sk.name);
          setText('');
          showToast(
            enabled ? `已取消 Skill：${sk.name}` : `已挂载 Skill：${sk.name}`,
          );
        },
      };
    });

    const all = [...builtinCommands, ...skillCommands];
    if (!cmdToken) return all;
    return all.filter(
      (item) =>
        item.command.slice(1).toLocaleLowerCase().includes(cmdToken) ||
        item.description.toLocaleLowerCase().includes(cmdToken),
    );
  }, [
    activeWorkspaceId,
    compactConversation,
    createNew,
    currentTitle,
    isSlashOpen,
    onClearDraft,
    selectedSkillNames,
    setActiveNavView,
    setText,
    showToast,
    skills,
    text,
    toggleSkill,
  ]);

  const activePopoverCount = isSlashOpen
    ? slashOptions.length
    : isAtOpen
      ? mentionOptions.length
      : 0;

  useEffect(() => {
    setPopoverIndex(0);
    popoverOptionRefs.current = {};
  }, [text, activePopoverCount]);

  useEffect(() => {
    if (!shouldScrollPopoverRef.current) return;
    shouldScrollPopoverRef.current = false;
    popoverOptionRefs.current[popoverIndex]?.scrollIntoView?.({
      block: 'nearest',
    });
  }, [popoverIndex]);

  return {
    isAtOpen,
    isSlashOpen,
    mentionOptions,
    slashOptions,
    activePopoverCount,
    popoverIndex,
    setPopoverIndex,
    popoverOptionRefs,
    shouldScrollPopoverRef,
    stripAtTrigger,
  };
}
