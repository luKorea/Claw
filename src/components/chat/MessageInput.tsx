import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpIcon,
  AtSignIcon,
  BookOpenIcon,
  BrainIcon,
  ChevronDownIcon,
  Columns3Icon,
  DownloadIcon,
  FileCode2Icon,
  FileTextIcon,
  FilmIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  Minimize2Icon,
  PaperclipIcon,
  PlugIcon,
  SlashIcon,
  SparklesIcon,
  SquareIcon,
  WrenchIcon,
  XIcon,
} from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';

import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { usePrompts } from '@/hooks/usePrompts';
import { useTimeoutMessage } from '@/hooks/useTimeoutMessage';
import { formatCompactTokens } from '@/lib/compaction';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { listMcpResources, readMcpResource } from '@/lib/mcp';
import { resolveModelSupportsThinking } from '@/lib/model-routing';
import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';
import { cn, uuid } from '@/lib/utils';
import {
  extractAttachmentText,
  getGitDiff,
  getGitStatus,
  webFetch,
} from '@/lib/workstation';
import { useArenaStore } from '@/stores/arena';
import { useChatStore } from '@/stores/chat';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMediaStore } from '@/stores/media';
import { useSettingsStore } from '@/stores/settings';
import { useSkillsStore } from '@/stores/skills';
import { useWorkspacesStore } from '@/stores/workspaces';
import { useWorkstationStore } from '@/stores/workstation';
import type {
  ApprovalMode,
  Attachment,
  AttachmentKind,
  ContextMention,
  FileTreeNode,
  McpResource,
} from '@/types/workstation';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PresetDropdown } from '@/components/chat/PresetDropdown';

interface Props {
  onSend?: () => void;
  className?: string;
}

interface MentionOption {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: typeof FileCode2Icon;
  onPick: () => Promise<void> | void;
}

interface SlashOption {
  id: string;
  command: string;
  label: string;
  description: string;
  badge?: string;
  icon: typeof Minimize2Icon;
  onExecute: (restArg: string) => Promise<void> | void;
}

const MAX_ROWS = 12;
const MAX_TEXT_ATTACHMENT_CHARS = 48_000;

const APPROVAL_LABELS: Record<ApprovalMode, string> = {
  'read-only': '只读',
  ask: '询问审批',
  'workspace-auto': '工作区自动',
  'full-auto': '全自动',
};

function flattenFiles(nodes: readonly FileTreeNode[], acc: FileTreeNode[] = []): FileTreeNode[] {
  for (const node of nodes) {
    if (!node.isDir) {
      acc.push(node);
    }
    if (node.children && node.children.length > 0) {
      flattenFiles(node.children, acc);
    }
  }
  return acc;
}

function inferAttachmentKind(fileName: string, mimeType: string): AttachmentKind {
  if (mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(fileName)) {
    return 'image';
  }
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    return 'pdf';
  }
  if (/\.(ts|tsx|js|jsx|rs|py|go|java|cpp|c|h|css|html|json|yaml|yml|toml|sh|sql)$/i.test(fileName)) {
    return 'code';
  }
  if (mimeType.startsWith('text/') || /\.(md|txt|csv|log)$/i.test(fileName)) {
    return 'text';
  }
  return 'file';
}

function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/png';
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const payload = dataUrl.slice(commaIdx + 1);
  return Math.max(0, Math.floor((payload.length * 3) / 4));
}

function basenameOfPath(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || 'attachment';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function fileToAttachment(file: File): Promise<Attachment> {
  const mimeType = file.type || 'application/octet-stream';
  const kind = inferAttachmentKind(file.name, mimeType);

  if (kind === 'image') {
    const dataUrl = await readFileAsDataUrl(file);
    return {
      id: `att_${uuid().slice(0, 8)}`,
      kind: 'image',
      name: file.name,
      mimeType: mimeType.startsWith('image/') ? mimeType : 'image/png',
      sizeBytes: file.size,
      dataUrl,
    };
  }

  let extractedText = '';
  let truncated = false;
  try {
    const rawText = await file.text();
    if (rawText.length > MAX_TEXT_ATTACHMENT_CHARS) {
      extractedText = rawText.slice(0, MAX_TEXT_ATTACHMENT_CHARS);
      truncated = true;
    } else {
      extractedText = rawText;
    }
  } catch {
    extractedText = `[二进制附件：${file.name}]`;
  }

  return {
    id: `att_${uuid().slice(0, 8)}`,
    kind,
    name: file.name,
    mimeType,
    sizeBytes: file.size,
    extractedText,
    truncated,
  };
}

function detectAtTrigger(value: string): { query: string; startIndex: number } | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(value);
  if (!match) return null;
  const query = match[2] ?? '';
  const startIndex = match.index + (match[1]?.length ?? 0);
  return { query, startIndex };
}

function hasOpenOverlayDialogOrPopover(): boolean {
  const ws = useWorkstationStore.getState();
  if (ws.commandPaletteOpen || ws.spotlightPreviewOpen) return true;
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"], [data-state="open"][data-slot="select-content"]',
    ),
  );
}

async function exportConversationMarkdown(
  title: string,
): Promise<'saved' | 'cancelled' | 'empty'> {
  const messages = useChatStore.getState().messages;
  if (messages.length === 0) return 'empty';
  const sections = messages.map((msg) => {
    const header =
      msg.role === 'user'
        ? '## User'
        : `## Assistant${msg.model ? ` (${msg.model})` : ''}`;
    const body = msg.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('\n\n');
    return `${header}\n\n${body}`;
  });
  const md = `# ${title}\n\n${sections.join('\n\n---\n\n')}\n`;
  const safeName = title.replace(/[\\/:*?"<>|]/g, '_').trim() || 'claw-chat';

  const saved = await saveTextFileWithDialog({
    defaultPath: `${safeName}.md`,
    content: md,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  return saved ? 'saved' : 'cancelled';
}

/**
 * 旗舰 2-Tier 命令输入台（Claude Desktop × Cherry Studio 融合形态）
 *
 * - 流式期间不禁用输入区，允许用户提前撰写下一条追问，仅禁用发送键并展示停止键；
 * - 提交后立即重置输入框高度，发送首步失败时自动回滚草稿与附件；
 * - 欢迎页（无会话）同样可选择提示词预设并在首条发送时生效；
 * - Tauri 桌面端通过 `read_image_as_data_url` 与文档同批读取，杜绝二次弹窗。
 */
export function MessageInput({ onSend, className }: Props) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mentions, setMentions] = useState<ContextMention[]>([]);
  const [pendingPreset, setPendingPreset] = useState<{
    id: string;
    name: string;
    content: string;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [mcpResources, setMcpResources] = useState<McpResource[]>([]);
  const [popoverIndex, setPopoverIndex] = useState(0);
  const [urlInputOpen, setUrlInputOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);

  const [toast, showToast] = useTimeoutMessage(2600);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popoverOptionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const shouldScrollPopoverRef = useRef(false);

  const { send, cancel, compactConversation, isStreaming, error } = useChat();
  const { current, createNew, update: updateConv } = useConversations();
  const { list: prompts, refresh: refreshPrompts } = usePrompts();

  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const defaultThinkingEnabled = useSettingsStore((s) => s.defaultThinkingEnabled);
  const defaultThinkingBudget = useSettingsStore((s) => s.defaultThinkingBudget);
  const defaultApprovalMode = useSettingsStore((s) => s.defaultApprovalMode);
  const setDefaultThinkingEnabled = useSettingsStore((s) => s.setDefaultThinkingEnabled);
  const setDefaultThinkingBudget = useSettingsStore((s) => s.setDefaultThinkingBudget);
  const sendShortcut = useSettingsStore((s) => s.sendShortcut);

  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspacesStore((s) => s.activeWorkspaceId);
  const fileTree = useWorkspacesStore((s) => s.fileTree);
  const knowledgeBases = useKnowledgeStore((s) => s.knowledgeBases);
  const toggleSelectedKb = useKnowledgeStore((s) => s.toggleSelectedKb);
  const selectedKbIds = useKnowledgeStore((s) => s.selectedKbIds);
  const skills = useSkillsStore((s) => s.skills);
  const selectedSkillNames = useSkillsStore((s) => s.selectedSkillNames);
  const toggleSkill = useSkillsStore((s) => s.toggleSkill);
  const mcpServers = useMcpServersStore((s) => s.servers);
  const setActiveNavView = useWorkstationStore((s) => s.setActiveNavView);
  const pendingSpotlightPrompt = useWorkstationStore(
    (s) => s.pendingSpotlightPrompt,
  );
  const consumePendingSpotlightPrompt = useWorkstationStore(
    (s) => s.consumePendingSpotlightPrompt,
  );

  const activeWorkspace =
    workspaces.find((w) => w.id === (current?.workspace_id ?? activeWorkspaceId)) ??
    null;
  const approvalMode: ApprovalMode =
    current?.approval_mode ?? activeWorkspace?.approvalMode ?? defaultApprovalMode;

  const activeModel = current?.model ?? defaultModel;
  const supportsThinking = resolveModelSupportsThinking(activeModel);

  const thinkingEnabled =
    current?.thinking_enabled !== undefined
      ? Boolean(current.thinking_enabled)
      : defaultThinkingEnabled;
  const thinkingBudget = current?.thinking_budget ?? defaultThinkingBudget;
  const [budgetDraft, setBudgetDraft] = useState(thinkingBudget);

  useEffect(() => {
    setBudgetDraft(thinkingBudget);
  }, [current?.id, thinkingBudget]);

  // 切换到已有会话后清理欢迎页待生效预设
  useEffect(() => {
    if (current?.id) {
      setPendingPreset(null);
    }
  }, [current?.id]);

  useEffect(() => {
    void refreshPrompts();
  }, [refreshPrompts]);

  useEffect(() => {
    if (!pendingSpotlightPrompt || pendingSpotlightPrompt.reply?.trim()) return;
    const payload = consumePendingSpotlightPrompt();
    if (!payload?.prompt) return;
    setText(payload.prompt);
    textareaRef.current?.focus();
    showToast('已从 Spotlight 导入提问');
  }, [pendingSpotlightPrompt, consumePendingSpotlightPrompt, showToast]);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{
        type?: ContextMention['type'];
        label?: string;
        value?: string;
        content?: string;
      }>;
      const detail = custom.detail;
      if (!detail?.label || !detail?.value) return;
      setMentions((prev) => {
        if (prev.some((m) => m.value === detail.value)) return prev;
        return [
          ...prev,
          {
            id: `m_${uuid().slice(0, 8)}`,
            type: detail.type ?? 'file',
            label: detail.label!,
            value: detail.value!,
            content: detail.content,
          },
        ];
      });
      textareaRef.current?.focus();
      showToast(`已引用 @${detail.label}`);
    };
    window.addEventListener('claw:insert-mention', handler);
    return () => window.removeEventListener('claw:insert-mention', handler);
  }, [showToast]);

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

  const addMention = useCallback((mention: ContextMention) => {
    setMentions((prev) => {
      if (prev.some((item) => item.type === mention.type && item.value === mention.value)) {
        return prev;
      }
      return [...prev, mention];
    });
  }, []);

  const stripAtTrigger = useCallback(() => {
    if (!atTrigger) return;
    setText((prev) => prev.slice(0, atTrigger.startIndex).trimEnd());
  }, [atTrigger]);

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

    if (matches('url web 网页 https http') || /^https?:\/\//i.test(atTrigger.query)) {
      const directUrl = /^https?:\/\//i.test(atTrigger.query) ? atTrigger.query : '';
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
            setUrlInputOpen(true);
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
            const res = await tauriInvoke<{ content: string }>('read_text_file', {
              path: file.path,
            });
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
        onExecute: (rest) => {
          setText('');
          if (rest) {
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
          setText('');
          setAttachments([]);
          setMentions([]);
          setPendingPreset(null);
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
          const status = await exportConversationMarkdown(current?.title ?? 'claw-chat');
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
    current?.title,
    isSlashOpen,
    selectedSkillNames,
    setActiveNavView,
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

  const adjustHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const lineHeight = 22;
    const maxHeight = lineHeight * MAX_ROWS + 16;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, []);

  const resetTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '';
  }, []);

  const appendFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      const converted = await Promise.all(list.map((f) => fileToAttachment(f)));
      setAttachments((prev) => [...prev, ...converted]);
      showToast(`已添加 ${converted.length} 个附件`);
    },
    [showToast],
  );

  const handlePickAttachment = async () => {
    if (isTauriRuntime()) {
      try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({
          multiple: true,
          title: '选择附件（文档、代码或图片）',
          filters: [
            {
              name: '文档、代码与图片',
              extensions: [
                'pdf',
                'docx',
                'xlsx',
                'md',
                'txt',
                'csv',
                'json',
                'ts',
                'tsx',
                'js',
                'jsx',
                'py',
                'rs',
                'go',
                'png',
                'jpg',
                'jpeg',
                'webp',
                'gif',
              ],
            },
          ],
        });
        const paths = Array.isArray(selected)
          ? selected
          : typeof selected === 'string'
            ? [selected]
            : [];
        if (paths.length === 0) return;

        const next: Attachment[] = [];
        let failedCount = 0;

        for (const p of paths) {
          try {
            const extKind = inferAttachmentKind(p, '');
            if (extKind === 'image') {
              const dataUrl = await tauriInvoke<string>('read_image_as_data_url', {
                path: p,
              });
              const name = basenameOfPath(p);
              next.push({
                id: `att_${uuid().slice(0, 8)}`,
                kind: 'image',
                name,
                mimeType: inferImageMimeFromPath(p),
                sizeBytes: estimateBase64Bytes(dataUrl),
                path: p,
                dataUrl,
              });
            } else {
              const extracted = await extractAttachmentText(p);
              next.push({
                id: `att_${uuid().slice(0, 8)}`,
                kind: inferAttachmentKind(extracted.name, extracted.mimeType),
                name: extracted.name,
                mimeType: extracted.mimeType,
                sizeBytes: extracted.sizeBytes,
                path: extracted.path,
                extractedText: extracted.extractedText,
                truncated: extracted.truncated,
              });
            }
          } catch {
            failedCount += 1;
          }
        }

        if (next.length > 0) {
          setAttachments((prev) => [...prev, ...next]);
          showToast(
            failedCount > 0
              ? `已添加 ${next.length} 个附件（${failedCount} 个读取失败）`
              : `已添加 ${next.length} 个本地附件`,
          );
        } else if (failedCount > 0) {
          showToast('所选附件读取失败，请检查文件格式与大小');
        }
        return;
      } catch {
        // 降级到标准文件输入
      }
    }
    fileInputRef.current?.click();
  };

  const handleFetchInlineUrl = async () => {
    const trimmed = urlDraft.trim();
    if (!trimmed) return;
    setFetchingUrl(true);
    try {
      const res = await webFetch(trimmed);
      addMention({
        id: `m_${uuid().slice(0, 8)}`,
        type: 'url',
        label: res.title || trimmed,
        value: res.finalUrl || trimmed,
        content: res.contentMarkdown,
      });
      setUrlDraft('');
      setUrlInputOpen(false);
      showToast(`已抓取网页：${res.title || trimmed}`);
    } catch {
      showToast('抓取网页失败，请检查 URL');
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleToggleThinking = async () => {
    const nextEnabled = !thinkingEnabled;
    if (current) {
      await updateConv({ id: current.id, thinking_enabled: nextEnabled });
    } else {
      setDefaultThinkingEnabled(nextEnabled);
    }
  };

  const handleSaveThinkingBudget = async (rawBudget: number) => {
    const clamped = Math.max(1024, Math.min(64000, Math.round(rawBudget)));
    setBudgetDraft(clamped);
    if (current) {
      await updateConv({ id: current.id, thinking_budget: clamped });
    } else {
      setDefaultThinkingBudget(clamped);
    }
  };

  const handleLaunchMedia = (tab: 'image' | 'video') => {
    useMediaStore.getState().setActiveTab(tab);
    setActiveNavView('media');
  };

  const submit = useCallback(async () => {
    const value = text.trim();
    if ((!value && attachments.length === 0) || isStreaming) return;

    if (value.startsWith('/')) {
      const [cmdRaw, ...restParts] = value.split(/\s+/);
      const cmd = (cmdRaw ?? '').toLocaleLowerCase();
      const rest = restParts.join(' ');
      if (cmd === '/arena') {
        setText('');
        resetTextareaHeight();
        if (rest) useArenaStore.getState().setPrompt(rest);
        setActiveNavView('arena');
        return;
      }
      if (cmd === '/clear') {
        setText('');
        resetTextareaHeight();
        setAttachments([]);
        setMentions([]);
        setPendingPreset(null);
        await createNew({ workspaceId: activeWorkspaceId });
        showToast('已创建新会话');
        return;
      }
      if (cmd === '/export') {
        setText('');
        resetTextareaHeight();
        const status = await exportConversationMarkdown(current?.title ?? 'claw-chat');
        if (status === 'saved') {
          showToast('已导出 Markdown 文件');
        } else if (status === 'empty') {
          showToast('当前会话暂无可导出消息');
        }
        return;
      }
      if (cmd.startsWith('/skill:')) {
        const skillName = cmdRaw?.slice('/skill:'.length) ?? '';
        if (skillName) {
          toggleSkill(skillName);
          setText('');
          resetTextareaHeight();
          showToast(`已切换 Skill：${skillName}`);
          return;
        }
      }
    }

    const outgoingRawText = text;
    const outgoingAttachments = attachments;
    const outgoingMentions = mentions;
    const outgoingPendingPreset = pendingPreset;

    setText('');
    resetTextareaHeight();
    setAttachments([]);
    setMentions([]);
    setPendingPreset(null);

    try {
      await send({
        text: value,
        system: current?.system_prompt ?? outgoingPendingPreset?.content ?? null,
        attachments: outgoingAttachments.length > 0 ? outgoingAttachments : undefined,
        mentions: outgoingMentions.length > 0 ? outgoingMentions : undefined,
      });
      onSend?.();
    } catch (e) {
      // 发送首步抛错（如缺 Key / 模型配置无效）时完整回滚草稿、附件、引用与预设，不丢失用户输入
      setText((prev) => (prev ? prev : outgoingRawText));
      setAttachments((prev) => (prev.length > 0 ? prev : outgoingAttachments));
      setMentions((prev) => (prev.length > 0 ? prev : outgoingMentions));
      if (outgoingPendingPreset) {
        setPendingPreset((prev) => prev ?? outgoingPendingPreset);
      }
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => adjustHeight());
      }
      console.warn('send failed', e);
    }
  }, [
    activeWorkspaceId,
    adjustHeight,
    attachments,
    createNew,
    current?.system_prompt,
    current?.title,
    isStreaming,
    mentions,
    onSend,
    pendingPreset,
    resetTextareaHeight,
    send,
    setActiveNavView,
    showToast,
    text,
    toggleSkill,
  ]);

  const applyPreset = useCallback(
    async (presetId: string) => {
      const preset = prompts.find((p) => p.id === presetId);
      if (!preset) {
        showToast('未找到对应预设');
        return;
      }
      if (!current) {
        setPendingPreset({
          id: preset.id,
          name: preset.name,
          content: preset.content,
        });
        showToast(`已选用预设：${preset.name}（将在发送首条消息时生效）`);
        textareaRef.current?.focus();
        return;
      }
      try {
        await updateConv({ id: current.id, system_prompt: preset.content });
        showToast(`已应用预设：${preset.name}`);
      } catch (e) {
        showToast('应用预设失败');
        console.warn('apply preset failed', e);
      }
    },
    [prompts, current, updateConv, showToast],
  );

  useHotkeys(
    'mod+enter',
    (e) => {
      e.preventDefault();
      if (!isStreaming) {
        void submit();
      }
    },
    { enableOnFormTags: ['TEXTAREA'] },
    [submit, isStreaming],
  );

  useHotkeys(
    'escape',
    () => {
      if (urlInputOpen) {
        setUrlInputOpen(false);
        return;
      }
      if (budgetOpen) {
        setBudgetOpen(false);
        return;
      }
      if (activePopoverCount > 0) return;
      if (hasOpenOverlayDialogOrPopover()) return;
      if (isStreaming) cancel();
    },
    { enableOnFormTags: ['TEXTAREA'] },
    [isStreaming, cancel, urlInputOpen, budgetOpen, activePopoverCount],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (activePopoverCount > 0 && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        shouldScrollPopoverRef.current = true;
        setPopoverIndex((prev) => (prev + 1) % activePopoverCount);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        shouldScrollPopoverRef.current = true;
        setPopoverIndex(
          (prev) => (prev - 1 + activePopoverCount) % activePopoverCount,
        );
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (isAtOpen) stripAtTrigger();
        else setText('');
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault();
        if (isSlashOpen) {
          const item = slashOptions[popoverIndex];
          if (item) {
            const rest = text.trim().split(/\s+/).slice(1).join(' ');
            void item.onExecute(rest);
          }
        } else if (isAtOpen) {
          const item = mentionOptions[popoverIndex];
          if (item) void item.onPick();
        }
        return;
      }
    }

    if (
      sendShortcut === 'enter' &&
      e.key === 'Enter' &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      if (!isStreaming) {
        void submit();
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) pastedImages.push(file);
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      void appendFiles(pastedImages);
    }
  };

  const canSend = Boolean(text.trim() || attachments.length > 0);
  const hasContextSignal = Boolean(activeWorkspace || selectedSkillNames.length > 0);
  const contextTooltip = [
    activeWorkspace ? `工作区：${activeWorkspace.name}` : '未绑定工作区',
    `审批：${APPROVAL_LABELS[approvalMode]}`,
    selectedSkillNames.length > 0
      ? `${selectedSkillNames.length} 个 Skills 生效`
      : `${skills.length} 个可用 Skills`,
  ].join(' · ');

  return (
    <div
      className={cn(
        '@container shrink-0 bg-background px-3 pt-1 pb-3.5 @[520px]:px-6 @[520px]:pb-4',
        className,
      )}
    >
      <div className="relative mx-auto w-full max-w-3xl">
        {/* Live @ 上下文引用浮层 */}
        {isAtOpen && (
          <div
            data-testid="at-mention-popover"
            className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl"
          >
            <div className="flex items-center justify-between border-b bg-surface-subtle px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
              <span>插入 @ 上下文引用</span>
              <span className="font-mono text-[10px]">↑↓ 选择 · ↵ 确认</span>
            </div>
            <div className="max-h-[236px] scroll-pb-2 space-y-0.5 overflow-y-auto px-1.5 pt-1.5 pb-2">
              {mentionOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                  没有匹配的文件、知识库或 MCP 资源
                </div>
              ) : (
                mentionOptions.map((item, idx) => {
                  const Icon = item.icon;
                  const active = idx === popoverIndex;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        popoverOptionRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setPopoverIndex(idx)}
                      onClick={() => void item.onPick()}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-muted/70',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 text-primary" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{item.label}</div>
                        {item.subtitle && (
                          <div className="truncate font-mono text-[10px] text-muted-foreground">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {item.group}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Live / 斜杠命令浮层 */}
        {isSlashOpen && (
          <div
            data-testid="slash-command-popover"
            className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-xl"
          >
            <div className="flex items-center justify-between border-b bg-surface-subtle px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
              <span>工作台命令与本地 Skills</span>
              <span className="font-mono text-[10px]">↑↓ 选择 · ↵ 执行</span>
            </div>
            <div className="max-h-[248px] scroll-pb-2 space-y-0.5 overflow-y-auto px-1.5 pt-1.5 pb-2">
              {slashOptions.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                  没有匹配的斜杠命令
                </div>
              ) : (
                slashOptions.map((item, idx) => {
                  const Icon = item.icon;
                  const active = idx === popoverIndex;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        popoverOptionRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setPopoverIndex(idx)}
                      onClick={() => {
                        const rest = text.trim().split(/\s+/).slice(1).join(' ');
                        void item.onExecute(rest);
                      }}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                        active
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-muted/70',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0 text-primary" />
                      <span className="shrink-0 font-mono font-semibold">
                        {item.label}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {item.description}
                      </span>
                      {item.badge && (
                        <span className="shrink-0 rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30">
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 内联 @网页 URL 抓取条 */}
        {urlInputOpen && (
          <div className="mb-2 flex items-center gap-2 rounded-xl border bg-card p-2 shadow-sm">
            <GlobeIcon className="size-4 shrink-0 text-primary" />
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleFetchInlineUrl();
                } else if (e.key === 'Escape') {
                  setUrlInputOpen(false);
                }
              }}
              placeholder="输入要抓取的网页 URL（如 https://docs.example.com）"
              className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
              autoFocus
            />
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={!urlDraft.trim() || fetchingUrl}
              onClick={() => void handleFetchInlineUrl()}
            >
              {fetchingUrl ? '抓取中…' : '添加引用'}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="size-7"
              onClick={() => setUrlInputOpen(false)}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        )}

        {/* 统一 2-Tier 命令卡片 */}
        <div
          data-testid="composer-card"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragging(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files?.length) {
              void appendFiles(e.dataTransfer.files);
            }
          }}
          className={cn(
            'relative rounded-2xl border border-border bg-card shadow-xs transition-all',
            'focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/12',
            dragging && 'border-dashed border-primary bg-primary/5',
            error && 'border-destructive/50',
          )}
        >
          {dragging && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-primary/10 text-xs font-medium text-primary backdrop-blur-[1px]">
              释放图片或文档以添加到对话
            </div>
          )}

          {/* Tier 1: 上层附件胶囊 + 宽敞文本输入框 */}
          <div className="px-3 pt-2.5 pb-1 @[520px]:px-3.5 @[520px]:pt-3 @[520px]:pb-1.5">
            {(attachments.length > 0 || mentions.length > 0 || pendingPreset) && (
              <div
                data-testid="composer-chips"
                className="mb-2 flex flex-wrap items-center gap-1.5"
              >
                {pendingPreset && (
                  <span
                    data-testid="composer-pending-preset"
                    className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:ring-primary/30"
                  >
                    <SparklesIcon className="size-3 shrink-0" />
                    <span>预设：{pendingPreset.name}</span>
                    <button
                      type="button"
                      aria-label={`移除预设 ${pendingPreset.name}`}
                      onClick={() => setPendingPreset(null)}
                      className="rounded hover:bg-primary/15"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                )}

                {mentions.map((mention) => (
                  <span
                    key={mention.id}
                    className="inline-flex items-center gap-1 rounded-md bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30"
                  >
                    <span>@{mention.label}</span>
                    <button
                      type="button"
                      aria-label={`移除引用 ${mention.label}`}
                      onClick={() =>
                        setMentions((prev) => prev.filter((m) => m.id !== mention.id))
                      }
                      className="rounded hover:bg-primary/15"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))}

                {attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border bg-surface-subtle px-2 py-1 text-[11px] text-foreground"
                  >
                    {att.kind === 'image' && att.dataUrl ? (
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        className="size-6 rounded object-cover"
                      />
                    ) : att.kind === 'image' ? (
                      <ImageIcon className="size-3.5 text-primary" />
                    ) : (
                      <FileTextIcon className="size-3.5 text-primary" />
                    )}
                    <span className="max-w-36 truncate font-medium">{att.name}</span>
                    <button
                      type="button"
                      aria-label={`移除附件 ${att.name}`}
                      onClick={() =>
                        setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                      }
                      className="rounded text-muted-foreground hover:text-foreground"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <Textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                adjustHeight();
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                isStreaming
                  ? '回复生成中，可提前输入下一条追问…'
                  : '向 Claw 提问，粘贴图片/文件，输入 @ 引用上下文或 / 触发技能…'
              }
              rows={2}
              className="min-h-[46px] w-full resize-none border-0 bg-transparent px-0.5 py-0.5 text-sm leading-6 shadow-none placeholder:text-muted-foreground focus-visible:ring-0"
            />
          </div>

          {/* Tier 2: 底部一体化单行工具栏 */}
          <div
            data-testid="composer-toolbar"
            className="flex flex-nowrap items-center justify-between gap-1 px-2 pt-1 pb-2 @[520px]:gap-2 @[520px]:px-2.5 @[520px]:pb-2.5"
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              aria-label="选择附件文件"
              accept="image/*,.pdf,.docx,.xlsx,.md,.txt,.csv,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go,.html,.css"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void appendFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />

            {/* 左侧快捷能力组（单行自适应，不折行） */}
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @[520px]:gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="添加附件"
                    disabled={isStreaming}
                    onClick={() => void handlePickAttachment()}
                    className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    <PaperclipIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>添加图片 / PDF / DOCX / 代码附件</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="插入上下文引用"
                    disabled={isStreaming}
                    onClick={() => {
                      setText((prev) =>
                        prev.endsWith('@') ? prev : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@`,
                      );
                      textareaRef.current?.focus();
                    }}
                    className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    <AtSignIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>引用 @文件 / @Git / @知识库 / @MCP</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label="斜杠命令"
                    disabled={isStreaming}
                    onClick={() => {
                      setText('/');
                      textareaRef.current?.focus();
                    }}
                    className="size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    <SlashIcon className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>斜杠命令 (/compact /arena /skill)</TooltipContent>
              </Tooltip>

              {supportsThinking && (
                <>
                  <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80 @[520px]:mx-1 @[520px]:h-4" />
                  <div
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center rounded-lg border transition-colors',
                      thinkingEnabled
                        ? 'border-transparent bg-primary/12 text-accent-foreground ring-1 ring-primary/20 dark:bg-primary/18 dark:text-accent-foreground dark:ring-primary/30'
                        : 'border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                    )}
                  >
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          data-testid="composer-thinking-toggle"
                          aria-label="深度思考"
                          aria-pressed={thinkingEnabled}
                          disabled={isStreaming}
                          onClick={() => void handleToggleThinking()}
                          className="inline-flex h-full items-center gap-1 px-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-50 @[520px]:px-2"
                        >
                          <BrainIcon className="size-3.5 shrink-0" />
                          <span
                            className={cn(
                              'whitespace-nowrap',
                              thinkingEnabled ? 'hidden @[480px]:inline' : 'hidden @[410px]:inline',
                            )}
                          >
                            思考
                          </span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>切换扩展深度思考 (⌘⇧T)</TooltipContent>
                    </Tooltip>

                    {thinkingEnabled && (
                      <Popover open={budgetOpen} onOpenChange={setBudgetOpen}>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            aria-label="思考预算设置"
                            disabled={isStreaming}
                            className="tabular-nums inline-flex h-full items-center gap-0.5 border-l border-primary/20 px-1.5 font-mono text-[11px] font-medium whitespace-nowrap hover:bg-primary/10 disabled:opacity-50"
                          >
                            <span>{formatCompactTokens(budgetDraft)}</span>
                            <ChevronDownIcon className="size-2.5 shrink-0 opacity-75" />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent align="start" className="w-56 space-y-2.5 p-3">
                          <div className="flex items-center justify-between">
                            <Label className="text-xs font-medium">思考 Token 预算</Label>
                            <span className="tabular-nums font-mono text-[11px] text-muted-foreground">
                              1k – 64k
                            </span>
                          </div>
                          <Input
                            type="number"
                            min={1024}
                            max={64000}
                            step={1024}
                            value={budgetDraft}
                            onChange={(e) => setBudgetDraft(Number(e.target.value) || 0)}
                            onBlur={() => void handleSaveThinkingBudget(budgetDraft)}
                            className="tabular-nums h-8 text-xs"
                          />
                          <div className="flex items-center gap-1">
                            {[4096, 10000, 32000].map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => {
                                  void handleSaveThinkingBudget(preset);
                                  setBudgetOpen(false);
                                }}
                                className={cn(
                                  'tabular-nums flex-1 rounded border py-1 font-mono text-[11px] transition-colors',
                                  budgetDraft === preset
                                    ? 'border-primary bg-primary/12 text-accent-foreground dark:bg-primary/18'
                                    : 'hover:bg-muted',
                                )}
                              >
                                {formatCompactTokens(preset)}
                              </button>
                            ))}
                          </div>
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                </>
              )}

              <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/80 @[520px]:mx-1 @[520px]:h-4" />

              {/* AI 生图 / AI 生视频 快捷入口 */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="composer-quick-image"
                    aria-label="AI 生图"
                    onClick={() => handleLaunchMedia('image')}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground @[520px]:px-2"
                  >
                    <ImageIcon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[420px]:inline">生图</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>打开 AI 图像创作工坊（文生图 / 图生图）</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="composer-quick-video"
                    aria-label="AI 生视频"
                    onClick={() => handleLaunchMedia('video')}
                    className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground @[520px]:px-2"
                  >
                    <FilmIcon className="size-3.5 shrink-0" />
                    <span className="hidden whitespace-nowrap @[420px]:inline">生视频</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>打开 AI 视频导演台（文生视频 / 首尾帧 I2V）</TooltipContent>
              </Tooltip>
            </div>

            {/* 右侧：反馈微提示 + 预设 + 工作区/技能微点 + 主色发送/停止按钮 */}
            <div className="flex shrink-0 items-center gap-1">
              {toast && (
                <span className="max-w-44 truncate rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                  {toast}
                </span>
              )}

              <PresetDropdown
                presets={prompts}
                disabled={isStreaming}
                onApply={(id) => void applyPreset(id)}
              />

              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-testid="composer-context-dot"
                    aria-label={contextTooltip}
                    onClick={() => setActiveNavView('agents')}
                    className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                  >
                    <span
                      className={cn(
                        'size-2 rounded-full',
                        hasContextSignal
                          ? 'bg-emerald-500 ring-2 ring-emerald-500/20'
                          : 'bg-muted-foreground/35',
                      )}
                    />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{contextTooltip}</TooltipContent>
              </Tooltip>

              {isStreaming ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-sm"
                      variant="destructive"
                      aria-label="停止生成"
                      onClick={cancel}
                      className="size-8 shrink-0 rounded-xl shadow-2xs"
                    >
                      <SquareIcon className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>停止生成 (Esc)</TooltipContent>
                </Tooltip>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-sm"
                      aria-label="发送消息"
                      onClick={() => void submit()}
                      disabled={!canSend}
                      className="size-8 shrink-0 rounded-xl shadow-2xs"
                    >
                      <ArrowUpIcon className="size-4" strokeWidth={2.3} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {sendShortcut === 'mod+enter'
                      ? '发送 (⌘+Enter)'
                      : '发送 (Enter · Shift+Enter 换行)'}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
