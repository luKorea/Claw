import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpIcon,
  AtSignIcon,
  BookOpenIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ClipboardIcon,
  Columns3Icon,
  CopyIcon,
  DownloadIcon,
  FileCode2Icon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FilesIcon,
  FilmIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  MicIcon,
  Minimize2Icon,
  PaperclipIcon,
  PlugIcon,
  RefreshCwIcon,
  SlashIcon,
  SparklesIcon,
  SquareIcon,
  Trash2Icon,
  Undo2Icon,
  WrenchIcon,
  XIcon,
} from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';

import { useChat } from '@/hooks/useChat';
import { useConversations } from '@/hooks/useConversations';
import { usePrompts } from '@/hooks/usePrompts';
import { useTimeoutMessage } from '@/hooks/useTimeoutMessage';
import {
  fetchImageUrlAsDataUrl,
  inferExtensionForLanguage,
  inspectPasteEvent,
  readSmartClipboard,
  type ClipboardFileEntry,
  type ClipboardImagePayload,
  type ClipboardSnapshot,
} from '@/lib/clipboard';
import { formatCompactTokens } from '@/lib/compaction';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { listMcpResources, readMcpResource } from '@/lib/mcp';
import { resolveModelSupportsThinking } from '@/lib/model-routing';
import {
  isTauriRuntime,
  shouldUseBrowserFallback,
  tauriInvoke,
} from '@/lib/tauri-bridge';
import { cn, uuid } from '@/lib/utils';
import {
  BrowserSpeechRecognizer,
  formatRecordingDuration,
  isBrowserSpeechRecognitionSupported,
  resolveVoiceSttTarget,
  transcribeRecordedBlob,
  VoiceRecorder,
} from '@/lib/voice';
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
const SMART_PASTE_LONG_TEXT_CHARS = 360;
const SMART_PASTE_LONG_TEXT_LINES = 10;

type AttachmentPickerCategory = 'image' | 'document' | 'code';

interface PickerCategoryConfig {
  title: string;
  filters: Array<{ name: string; extensions: string[] }>;
  browserAccept: string;
}

const ATTACHMENT_PICKER_CONFIG: Record<AttachmentPickerCategory, PickerCategoryConfig> = {
  image: {
    title: '选择图片',
    filters: [
      {
        name: '图片文件',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'],
      },
    ],
    browserAccept: 'image/*',
  },
  document: {
    title: '选择文档或表格',
    filters: [
      {
        name: '文档与表格',
        extensions: ['pdf', 'docx', 'xlsx', 'csv', 'md', 'txt'],
      },
    ],
    browserAccept: '.pdf,.docx,.xlsx,.csv,.md,.txt',
  },
  code: {
    title: '选择代码或任意文件',
    filters: [
      {
        name: '代码与文本文件',
        extensions: [
          'ts',
          'tsx',
          'js',
          'jsx',
          'py',
          'rs',
          'go',
          'json',
          'yaml',
          'yml',
          'sql',
          'html',
          'css',
          'sh',
          'log',
          'txt',
          'md',
        ],
      },
      {
        name: '所有文件',
        extensions: ['*'],
      },
    ],
    browserAccept: '',
  },
};

type SmartPasteState =
  | {
      kind: 'images';
      attachmentIds: string[];
      previewUrl: string;
      name: string;
      width?: number;
      height?: number;
      count: number;
      fallbackText?: string;
    }
  | {
      kind: 'files';
      files: ClipboardFileEntry[];
    }
  | {
      kind: 'image-url';
      url: string;
    }
  | {
      kind: 'web-url';
      url: string;
    }
  | {
      kind: 'long-text';
      pastedText: string;
      lineCount: number;
      charCount: number;
      sizeBytes: number;
      detectedLanguage?: string;
    };

const APPROVAL_LABELS: Record<ApprovalMode, string> = {
  'read-only': '只读',
  ask: '询问审批',
  'workspace-auto': '工作区自动',
  'full-auto': '全自动',
};

const ATTACHMENT_KIND_LABELS: Record<AttachmentKind, string> = {
  image: '图片',
  pdf: 'PDF 文档',
  code: '代码片段',
  text: '文本附件',
  file: '文档附件',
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
  if (mimeType.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(fileName)) {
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
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/png';
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const payload = dataUrl.slice(commaIdx + 1);
  return Math.max(0, Math.floor((payload.length * 3) / 4));
}

function measureUtf8Bytes(content: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(content).length;
  }
  return content.length;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUrlHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl.slice(0, 40);
  }
}

function clipboardImageToAttachment(
  image: ClipboardImagePayload,
  path?: string,
): Attachment {
  return {
    id: `att_${uuid().slice(0, 8)}`,
    kind: 'image',
    name: image.sourceName || 'clipboard-image.png',
    mimeType: image.mimeType || 'image/png',
    sizeBytes: image.sizeBytes || estimateBase64Bytes(image.dataUrl),
    path,
    dataUrl: image.dataUrl,
  };
}

function textSnippetToAttachment(content: string, detectedLanguage?: string): Attachment {
  const ext = inferExtensionForLanguage(detectedLanguage) || 'txt';
  const isCode = Boolean(detectedLanguage && detectedLanguage !== 'text');
  const truncated = content.length > MAX_TEXT_ATTACHMENT_CHARS;
  const extractedText = truncated ? content.slice(0, MAX_TEXT_ATTACHMENT_CHARS) : content;
  const mimeType = detectedLanguage === 'json' ? 'application/json' : 'text/plain';

  return {
    id: `att_${uuid().slice(0, 8)}`,
    kind: isCode ? 'code' : 'text',
    name: `clipboard-snippet.${ext}`,
    mimeType,
    sizeBytes: measureUtf8Bytes(content),
    extractedText,
    truncated,
  };
}

/** 从输入框正文移除刚刚粘贴的精确片段，兼容 textarea 将 CRLF/CR 归一化为 LF 后的匹配。 */
function removeExactSlice(source: string, slice: string): string {
  if (!slice) return source;
  let effectiveSlice = slice;
  let idx = source.lastIndexOf(effectiveSlice);
  if (idx < 0) {
    const normalized = slice.replace(/\r\n|\r/g, '\n');
    if (normalized !== slice) {
      idx = source.lastIndexOf(normalized);
      effectiveSlice = normalized;
    }
  }
  if (idx < 0) return source;
  const before = source.slice(0, idx);
  const after = source.slice(idx + effectiveSlice.length);
  if (!before.trim() && !after.trim()) return '';
  if (before.endsWith(' ') && after.startsWith(' ')) {
    return `${before}${after.slice(1)}`;
  }
  if (!after.trim()) {
    return before.replace(/[ \t\n]+$/, '');
  }
  if (!before.trim()) {
    return after.replace(/^[ \t\n]+/, '');
  }
  return `${before}${after}`;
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
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [clipboardSnapshot, setClipboardSnapshot] = useState<ClipboardSnapshot | null>(null);
  const [clipboardLoading, setClipboardLoading] = useState(false);
  const [clipboardActionBusy, setClipboardActionBusy] = useState(false);
  const [smartPaste, setSmartPaste] = useState<SmartPasteState | null>(null);
  const [smartPasteBusy, setSmartPasteBusy] = useState(false);
  const [previewAttachmentId, setPreviewAttachmentId] = useState<string | null>(null);
  const [copiedPreview, setCopiedPreview] = useState(false);
  const [voicePhase, setVoicePhase] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceInterimText, setVoiceInterimText] = useState('');

  const [toast, showToast] = useTimeoutMessage(2600);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const popoverOptionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const shouldScrollPopoverRef = useRef(false);
  const clipboardReqSeqRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceEngineRef = useRef<'api' | 'browser' | null>(null);
  const voiceRecorderRef = useRef<VoiceRecorder | null>(null);
  const speechRecognizerRef = useRef<BrowserSpeechRecognizer | null>(null);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
          setSmartPaste(null);
          setPreviewAttachmentId(null);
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

  const previewAttachment = useMemo(
    () => attachments.find((item) => item.id === previewAttachmentId) ?? null,
    [attachments, previewAttachmentId],
  );

  useEffect(() => {
    setCopiedPreview(false);
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [previewAttachmentId]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
      if (voiceTimerRef.current) {
        clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      voiceRecorderRef.current?.cancel();
      voiceRecorderRef.current = null;
      speechRecognizerRef.current?.cancel();
      speechRecognizerRef.current = null;
    },
    [],
  );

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

  const scheduleAdjustHeight = useCallback(() => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => adjustHeight());
    } else {
      adjustHeight();
    }
  }, [adjustHeight]);

  const insertTextIntoComposer = useCallback(
    (snippet: string) => {
      if (!snippet) return;
      const el = textareaRef.current;
      setText((prev) => {
        if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
          const start = el.selectionStart;
          const end = el.selectionEnd;
          if (start !== end || start < prev.length) {
            return `${prev.slice(0, start)}${snippet}${prev.slice(end)}`;
          }
        }
        if (!prev) return snippet;
        const needsBreak = snippet.includes('\n') && !prev.endsWith('\n');
        const needsSpace = !needsBreak && !/\s$/.test(prev);
        return `${prev}${needsBreak ? '\n' : needsSpace ? ' ' : ''}${snippet}`;
      });
      scheduleAdjustHeight();
      textareaRef.current?.focus();
    },
    [scheduleAdjustHeight],
  );

  const appendFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return [];
      const converted = await Promise.all(list.map((f) => fileToAttachment(f)));
      setAttachments((prev) => [...prev, ...converted]);
      showToast(`已添加 ${converted.length} 个附件`);
      return converted;
    },
    [showToast],
  );

  const attachLocalPaths = useCallback(
    async (paths: readonly string[]): Promise<Attachment[]> => {
      if (paths.length === 0) return [];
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
      return next;
    },
    [showToast],
  );

  const attachClipboardFiles = useCallback(
    async (
      files: readonly ClipboardFileEntry[],
      preloadedImage?: ClipboardImagePayload | null,
    ): Promise<Attachment[]> => {
      if (files.length === 0) return [];
      const next: Attachment[] = [];
      let failedCount = 0;

      for (const file of files) {
        try {
          if (file.kind === 'image') {
            try {
              const dataUrl = await tauriInvoke<string>('read_image_as_data_url', {
                path: file.path,
              });
              next.push({
                id: `att_${uuid().slice(0, 8)}`,
                kind: 'image',
                name: file.name || basenameOfPath(file.path),
                mimeType: inferImageMimeFromPath(file.path),
                sizeBytes: file.sizeBytes || estimateBase64Bytes(dataUrl),
                path: file.path,
                dataUrl,
              });
            } catch (readErr) {
              if (files.length === 1 && preloadedImage?.dataUrl) {
                next.push(clipboardImageToAttachment(preloadedImage, file.path));
              } else {
                throw readErr;
              }
            }
          } else {
            const extracted = await extractAttachmentText(file.path);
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
            ? `已附加 ${next.length} 个文件（${failedCount} 个读取失败）`
            : `已附加 ${next.length} 个剪贴板文件`,
        );
      } else if (failedCount > 0) {
        showToast('读取剪贴板文件失败，请检查文件是否存在');
      }
      return next;
    },
    [showToast],
  );

  const refreshClipboardSnapshot = useCallback(
    async (options?: { manual?: boolean }) => {
      const seq = ++clipboardReqSeqRef.current;
      setClipboardLoading(true);
      try {
        const snapshot = await readSmartClipboard();
        if (seq !== clipboardReqSeqRef.current) return;
        setClipboardSnapshot(snapshot);
        if (
          options?.manual &&
          snapshot.kind === 'empty' &&
          !snapshot.image &&
          snapshot.files.length === 0 &&
          !snapshot.text?.trim()
        ) {
          showToast('剪贴板暂无图片、文件或可用文本');
        }
      } catch {
        if (seq !== clipboardReqSeqRef.current) return;
        setClipboardSnapshot(null);
        if (options?.manual) {
          showToast('无法读取系统剪贴板，请检查权限后重试');
        }
      } finally {
        if (seq === clipboardReqSeqRef.current) {
          setClipboardLoading(false);
        }
      }
    },
    [showToast],
  );

  const handleAttachMenuOpenChange = useCallback(
    (open: boolean) => {
      setAttachMenuOpen(open);
      if (open) {
        void refreshClipboardSnapshot({ manual: false });
      }
    },
    [refreshClipboardSnapshot],
  );

  const handlePickAttachmentByCategory = useCallback(
    async (category: AttachmentPickerCategory) => {
      const cfg = ATTACHMENT_PICKER_CONFIG[category];
      setAttachMenuOpen(false);

      if (isTauriRuntime()) {
        try {
          const { open } = await import('@tauri-apps/plugin-dialog');
          const selected = await open({
            multiple: true,
            title: cfg.title,
            filters: cfg.filters,
          });
          const paths = Array.isArray(selected)
            ? selected
            : typeof selected === 'string'
              ? [selected]
              : [];
          if (paths.length === 0) return;
          await attachLocalPaths(paths);
          return;
        } catch {
          // 降级到标准文件输入
        }
      }

      const input = fileInputRef.current;
      if (input) {
        input.accept = cfg.browserAccept;
        input.click();
      }
    },
    [attachLocalPaths],
  );

  const handleClipboardAttachImage = useCallback(
    (image: ClipboardImagePayload) => {
      const att = clipboardImageToAttachment(image);
      setAttachments((prev) => [...prev, att]);
      setAttachMenuOpen(false);
      showToast('已添加剪贴板图片附件');
    },
    [showToast],
  );

  const handleHandoffToMedia = useCallback(
    (target: 'i2i' | 'i2v', imageUrl: string, removeAttachmentIds?: readonly string[]) => {
      const promptHint = text.trim() || undefined;
      if (target === 'i2i') {
        useMediaStore.getState().handoffImageToImage(imageUrl, promptHint);
      } else {
        useMediaStore.getState().handoffImageToVideo(imageUrl, promptHint);
      }
      if (removeAttachmentIds && removeAttachmentIds.length > 0) {
        setAttachments((prev) => prev.filter((item) => !removeAttachmentIds.includes(item.id)));
      }
      setAttachMenuOpen(false);
      setSmartPaste(null);
      setPreviewAttachmentId(null);
      setActiveNavView('media');
      showToast(target === 'i2i' ? '已送入 AI 图生图' : '已送入 AI 图生视频');
    },
    [setActiveNavView, showToast, text],
  );

  const handleClipboardAttachFiles = useCallback(
    async (files: readonly ClipboardFileEntry[], preloadedImage?: ClipboardImagePayload | null) => {
      setClipboardActionBusy(true);
      try {
        await attachClipboardFiles(files, preloadedImage);
        setAttachMenuOpen(false);
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [attachClipboardFiles],
  );

  const handleClipboardFetchImageUrl = useCallback(
    async (url: string) => {
      setClipboardActionBusy(true);
      try {
        const img = await fetchImageUrlAsDataUrl(url);
        setAttachments((prev) => [...prev, clipboardImageToAttachment(img)]);
        setAttachMenuOpen(false);
        showToast('已拉取远程图片为附件');
      } catch {
        showToast('拉取远程图片失败，请检查链接是否可访问');
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [showToast],
  );

  const handleClipboardFetchWebUrl = useCallback(
    async (url: string) => {
      setClipboardActionBusy(true);
      try {
        const res = await webFetch(url);
        addMention({
          id: `m_${uuid().slice(0, 8)}`,
          type: 'url',
          label: res.title || url,
          value: res.finalUrl || url,
          content: res.contentMarkdown,
        });
        setAttachMenuOpen(false);
        showToast(`已抓取网页：${res.title || url}`);
      } catch {
        showToast('网页抓取失败，请检查链接');
      } finally {
        setClipboardActionBusy(false);
      }
    },
    [addMention, showToast],
  );

  const handleClipboardAddTextCard = useCallback(
    (content: string, detectedLanguage?: string) => {
      const att = textSnippetToAttachment(content, detectedLanguage);
      setAttachments((prev) => [...prev, att]);
      setAttachMenuOpen(false);
      showToast(`已添加附件卡片 ${att.name}`);
    },
    [showToast],
  );

  const handleSmartPasteFetchImageUrl = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        const img = await fetchImageUrlAsDataUrl(url);
        setAttachments((prev) => [...prev, clipboardImageToAttachment(img)]);
        setText((prev) => removeExactSlice(prev, url));
        setSmartPaste(null);
        scheduleAdjustHeight();
        showToast('已拉取图片并替换为附件');
      } catch {
        showToast('拉取图片链接失败，已保留原链接');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [scheduleAdjustHeight, showToast],
  );

  const handleSmartPasteImageUrlToI2i = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        let resolvedUrl = url;
        try {
          const img = await fetchImageUrlAsDataUrl(url);
          if (img.dataUrl) {
            resolvedUrl = img.dataUrl;
          }
        } catch {
          // 若远程图片无法代理转 dataUrl，则保留原 URL 交给媒体工坊处理
        }
        const cleanedText = removeExactSlice(text, url);
        setText(cleanedText);
        useMediaStore
          .getState()
          .handoffImageToImage(resolvedUrl, cleanedText.trim() || undefined);
        setSmartPaste(null);
        setActiveNavView('media');
        showToast('已送入 AI 图生图');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [setActiveNavView, showToast, text],
  );

  const handleSmartPasteFetchWebUrl = useCallback(
    async (url: string) => {
      setSmartPasteBusy(true);
      try {
        const res = await webFetch(url);
        addMention({
          id: `m_${uuid().slice(0, 8)}`,
          type: 'url',
          label: res.title || url,
          value: res.finalUrl || url,
          content: res.contentMarkdown,
        });
        setText((prev) => removeExactSlice(prev, url));
        setSmartPaste(null);
        scheduleAdjustHeight();
        showToast(`已抓取网页：${res.title || url}`);
      } catch {
        showToast('抓取网页失败，已保留原链接');
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [addMention, scheduleAdjustHeight, showToast],
  );

  const handleSmartPasteAttachFiles = useCallback(
    async (files: readonly ClipboardFileEntry[]) => {
      setSmartPasteBusy(true);
      try {
        await attachClipboardFiles(files);
        setSmartPaste(null);
      } finally {
        setSmartPasteBusy(false);
      }
    },
    [attachClipboardFiles],
  );

  const handleSmartPasteCollapseLongText = useCallback(
    (pastedText: string, detectedLanguage?: string) => {
      const att = textSnippetToAttachment(pastedText, detectedLanguage);
      setAttachments((prev) => [...prev, att]);
      setText((prev) => removeExactSlice(prev, pastedText));
      setSmartPaste(null);
      scheduleAdjustHeight();
      showToast(`已折叠为附件 ${att.name}`);
    },
    [scheduleAdjustHeight, showToast],
  );

  const removeAttachmentById = useCallback((id: string) => {
    setAttachments((prev) => {
      const next = prev.filter((item) => item.id !== id);
      setSmartPaste((cur) => {
        if (cur?.kind !== 'images') return cur;
        const remainingIds = cur.attachmentIds.filter((attId) => attId !== id);
        if (remainingIds.length === 0) return null;
        if (remainingIds.length === cur.attachmentIds.length) return cur;
        const primaryChanged = remainingIds[0] !== cur.attachmentIds[0];
        const nextPrimary = next.find((item) => item.id === remainingIds[0]);
        if (!nextPrimary) return null;
        return {
          ...cur,
          attachmentIds: remainingIds,
          count: remainingIds.length,
          previewUrl: nextPrimary.dataUrl ?? '',
          name: nextPrimary.name,
          ...(primaryChanged ? { width: undefined, height: undefined } : {}),
        };
      });
      return next;
    });
  }, []);

  const handleCopyPreviewAttachment = useCallback(
    async (att: Attachment) => {
      const contentToCopy =
        att.kind === 'image'
          ? (att.dataUrl ?? att.path ?? att.name)
          : (att.extractedText ?? '');
      if (!contentToCopy) {
        showToast('暂无可复制内容');
        return;
      }
      try {
        await navigator.clipboard?.writeText(contentToCopy);
        setCopiedPreview(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedPreview(false);
          copyTimerRef.current = null;
        }, 1800);
        showToast(att.kind === 'image' ? '已复制图片链接' : '已复制附件内容');
      } catch {
        showToast('复制失败，请手动选中复制');
      }
    },
    [showToast],
  );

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

  const clearVoiceTimer = useCallback(() => {
    if (voiceTimerRef.current) {
      clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
  }, []);

  const startVoiceTimer = useCallback(() => {
    clearVoiceTimer();
    setVoiceSeconds(0);
    voiceTimerRef.current = setInterval(() => {
      setVoiceSeconds((prev) => prev + 1);
    }, 1000);
  }, [clearVoiceTimer]);

  const startBrowserVoiceRecognition = useCallback(() => {
    try {
      const recognizer = new BrowserSpeechRecognizer();
      speechRecognizerRef.current = recognizer;
      voiceEngineRef.current = 'browser';
      setVoiceInterimText('');
      setVoicePhase('recording');
      startVoiceTimer();

      recognizer.start({
        onInterim: (interim) => {
          setVoiceInterimText(interim);
        },
        onError: (message) => {
          clearVoiceTimer();
          speechRecognizerRef.current = null;
          voiceEngineRef.current = null;
          setVoiceInterimText('');
          setVoicePhase('idle');
          showToast(message);
        },
        onEnd: (finalText) => {
          clearVoiceTimer();
          speechRecognizerRef.current = null;
          voiceEngineRef.current = null;
          setVoiceInterimText('');
          setVoicePhase('idle');
          if (finalText.trim()) {
            insertTextIntoComposer(finalText.trim());
            showToast('已通过系统语音识别插入');
          } else {
            showToast('未识别到语音内容，请重试');
          }
        },
      });
    } catch (err) {
      clearVoiceTimer();
      speechRecognizerRef.current = null;
      voiceEngineRef.current = null;
      setVoiceInterimText('');
      setVoicePhase('idle');
      showToast(
        err instanceof Error ? err.message : '无法启动系统语音识别，请检查麦克风权限',
      );
    }
  }, [clearVoiceTimer, insertTextIntoComposer, showToast, startVoiceTimer]);

  const handleVoiceToggle = useCallback(async () => {
    if (voicePhase === 'transcribing') return;

    if (voicePhase === 'recording') {
      clearVoiceTimer();
      const activeEngine = voiceEngineRef.current;

      if (activeEngine === 'browser') {
        const recognizer = speechRecognizerRef.current;
        voiceEngineRef.current = null;
        if (recognizer) {
          recognizer.stop();
        } else {
          setVoiceInterimText('');
          setVoicePhase('idle');
        }
        return;
      }

      const recorder = voiceRecorderRef.current;
      voiceRecorderRef.current = null;
      voiceEngineRef.current = null;
      if (!recorder) {
        setVoicePhase('idle');
        return;
      }

      setVoicePhase('transcribing');
      try {
        const recorded = await recorder.stop();
        const result = await transcribeRecordedBlob(recorded.blob, {
          mimeType: recorded.mimeType,
        });
        if (result.text) {
          insertTextIntoComposer(result.text);
          showToast('语音已转写');
        } else {
          showToast('未识别到有效语音内容，请重试');
        }
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : '语音转写失败，请检查语音模型配置',
        );
      } finally {
        setVoicePhase('idle');
        setVoiceSeconds(0);
      }
      return;
    }

    const apiTarget = resolveVoiceSttTarget();
    const canUseApiRecorder =
      Boolean(apiTarget) && !shouldUseBrowserFallback() && VoiceRecorder.isSupported();

    if (canUseApiRecorder) {
      const recorder = new VoiceRecorder();
      try {
        await recorder.start();
        voiceRecorderRef.current = recorder;
        voiceEngineRef.current = 'api';
        setVoicePhase('recording');
        startVoiceTimer();
        return;
      } catch (err) {
        recorder.cancel();
        const message = err instanceof Error ? err.message : '无法启动麦克风录音';
        if (
          !message.includes('权限被拒绝') &&
          isBrowserSpeechRecognitionSupported()
        ) {
          startBrowserVoiceRecognition();
          return;
        }
        showToast(message);
        return;
      }
    }

    if (isBrowserSpeechRecognitionSupported()) {
      startBrowserVoiceRecognition();
      return;
    }

    showToast(
      apiTarget
        ? '当前环境暂不支持麦克风录音或系统语音识别，请检查麦克风权限'
        : '请先在设置中配置 OpenAI 或兼容中转站模型，或使用支持系统语音识别的运行环境',
    );
  }, [
    clearVoiceTimer,
    insertTextIntoComposer,
    showToast,
    startBrowserVoiceRecognition,
    startVoiceTimer,
    voicePhase,
  ]);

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
        setSmartPaste(null);
        setPreviewAttachmentId(null);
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
    setSmartPaste(null);
    setPreviewAttachmentId(null);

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
      if (attachMenuOpen) {
        setAttachMenuOpen(false);
        return;
      }
      if (previewAttachmentId) {
        setPreviewAttachmentId(null);
        return;
      }
      if (activePopoverCount > 0) return;
      if (hasOpenOverlayDialogOrPopover()) return;
      if (isStreaming) cancel();
    },
    { enableOnFormTags: ['TEXTAREA'] },
    [
      isStreaming,
      cancel,
      urlInputOpen,
      budgetOpen,
      attachMenuOpen,
      previewAttachmentId,
      activePopoverCount,
    ],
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
    const inspection = inspectPasteEvent({ clipboardData: e.clipboardData });

    // 1) 直接从剪贴板拿到图片（截图 / 网页复制图片）
    if (inspection.images.length > 0) {
      e.preventDefault();
      const fallbackText = inspection.text.trim() ? inspection.text : undefined;
      void (async () => {
        const convertedImages = await Promise.all(
          inspection.images.map((file) => fileToAttachment(file)),
        );
        const convertedOthers =
          inspection.files.length > 0
            ? await Promise.all(inspection.files.map((file) => fileToAttachment(file)))
            : [];
        const allNew = [...convertedImages, ...convertedOthers];
        if (allNew.length === 0) return;
        setAttachments((prev) => [...prev, ...allNew]);
        const primary = convertedImages[0];
        if (primary) {
          setSmartPaste({
            kind: 'images',
            attachmentIds: convertedImages.map((item) => item.id),
            previewUrl: primary.dataUrl ?? '',
            name: primary.name,
            count: convertedImages.length,
            fallbackText,
          });
        }
      })();
      return;
    }

    // 2) 直接携带非图片 File 对象
    if (inspection.files.length > 0) {
      e.preventDefault();
      void appendFiles(inspection.files);
      return;
    }

    // 3) macOS WKWebView 下复制 Finder 文件或 AppKit TIFF 截图时 clipboardData 可能为空，回退原生读取
    if (!inspection.text.trim()) {
      void readSmartClipboard()
        .then((snapshot) => {
          if (snapshot.kind === 'files' && snapshot.files.length > 0) {
            setSmartPaste({ kind: 'files', files: snapshot.files });
            return;
          }
          if (snapshot.image?.dataUrl) {
            const att = clipboardImageToAttachment(
              snapshot.image,
              snapshot.files.length === 1 ? snapshot.files[0]?.path : undefined,
            );
            setAttachments((prev) => [...prev, att]);
            setSmartPaste({
              kind: 'images',
              attachmentIds: [att.id],
              previewUrl: snapshot.image.dataUrl,
              name: att.name,
              width: snapshot.image.width,
              height: snapshot.image.height,
              count: 1,
              fallbackText: snapshot.text?.trim() ? snapshot.text : undefined,
            });
            return;
          }
          if (snapshot.files.length > 0) {
            setSmartPaste({ kind: 'files', files: snapshot.files });
          }
        })
        .catch(() => {
          // 剪贴板不可用时静默忽略，不干扰用户输入
        });
      return;
    }

    // 4) 纯文本粘贴：永不拦截默认粘贴，按内容特征弹出非阻塞智能选择条
    const { snapshot, text: pastedText } = inspection;
    if (snapshot.kind === 'url' && snapshot.urls.length === 1) {
      const targetUrl = snapshot.urls[0]!;
      setSmartPaste({
        kind: snapshot.isImageUrl ? 'image-url' : 'web-url',
        url: targetUrl,
      });
      return;
    }

    const lineCount = snapshot.lineCount || pastedText.split(/\r?\n/).length;
    const charCount = snapshot.charCount || pastedText.length;
    if (
      charCount >= SMART_PASTE_LONG_TEXT_CHARS ||
      lineCount >= SMART_PASTE_LONG_TEXT_LINES
    ) {
      setSmartPaste({
        kind: 'long-text',
        pastedText,
        lineCount,
        charCount,
        sizeBytes: measureUtf8Bytes(pastedText),
        detectedLanguage: snapshot.detectedLanguage,
      });
    }
  };

  const canSend = Boolean(text.trim() || attachments.length > 0);
  const showClipboardFilesCard = Boolean(
    clipboardSnapshot &&
      clipboardSnapshot.files.length > 0 &&
      (clipboardSnapshot.kind === 'files' || !clipboardSnapshot.image?.dataUrl),
  );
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
          <div className="claw-panel-enter mb-2 flex items-center gap-2 rounded-xl border border-border/80 bg-card p-2 shadow-sm">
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
              className="claw-press h-7 px-2.5 text-xs"
              disabled={!urlDraft.trim() || fetchingUrl}
              onClick={() => void handleFetchInlineUrl()}
            >
              {fetchingUrl ? '抓取中…' : '添加引用'}
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="关闭网页抓取条"
              className="claw-press size-7"
              onClick={() => setUrlInputOpen(false)}
            >
              <XIcon className="size-3.5" />
            </Button>
          </div>
        )}

        {/* 非阻塞智能粘贴选择条（不抢焦点、可一键转换/折叠/撤销） */}
        {smartPaste && (
          <div
            data-testid="smart-paste-bar"
            role="region"
            aria-label="智能粘贴建议"
            className="claw-panel-enter mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-popover/95 px-2.5 py-2 text-xs shadow-sm backdrop-blur-sm"
          >
            {smartPaste.kind === 'images' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  {smartPaste.previewUrl ? (
                    <img
                      src={smartPaste.previewUrl}
                      alt={smartPaste.name}
                      className="size-8 shrink-0 rounded-md border border-border/70 object-cover"
                    />
                  ) : (
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                      <ImageIcon className="size-4" />
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-foreground">
                      <span className="truncate">
                        已读取剪贴板图片
                        {smartPaste.count > 1 ? ` ×${smartPaste.count}` : ''}
                      </span>
                      {smartPaste.width && smartPaste.height && (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                          {smartPaste.width}×{smartPaste.height}
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {smartPaste.name}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                    onClick={() => setSmartPaste(null)}
                  >
                    保留在对话
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                    onClick={() =>
                      handleHandoffToMedia(
                        'i2i',
                        smartPaste.previewUrl,
                        smartPaste.attachmentIds,
                      )
                    }
                  >
                    转去 AI 图生图
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                    onClick={() =>
                      handleHandoffToMedia(
                        'i2v',
                        smartPaste.previewUrl,
                        smartPaste.attachmentIds,
                      )
                    }
                  >
                    转去 AI 图生视频
                  </Button>
                  {smartPaste.fallbackText && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        const fallback = smartPaste.fallbackText;
                        setAttachments((prev) =>
                          prev.filter(
                            (item) => !smartPaste.attachmentIds.includes(item.id),
                          ),
                        );
                        setSmartPaste(null);
                        if (fallback) {
                          insertTextIntoComposer(fallback);
                        }
                        showToast('已改为粘贴纯文本');
                      }}
                    >
                      改粘贴纯文本
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      setAttachments((prev) =>
                        prev.filter(
                          (item) => !smartPaste.attachmentIds.includes(item.id),
                        ),
                      );
                      setSmartPaste(null);
                      showToast('已撤销粘贴的图片');
                    }}
                  >
                    <Undo2Icon className="size-3" />
                    <span>撤销</span>
                  </Button>
                </div>
              </>
            )}

            {smartPaste.kind === 'files' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <FilesIcon className="size-3.5" />
                  </span>
                  <span className="truncate font-medium text-foreground">
                    检测到剪贴板中的 {smartPaste.files.length} 个本地文件（
                    {smartPaste.files[0]?.name}
                    {smartPaste.files.length > 1 ? '…' : ''}）
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                    disabled={smartPasteBusy}
                    onClick={() => void handleSmartPasteAttachFiles(smartPaste.files)}
                  >
                    {smartPasteBusy ? '读取中…' : '全部作为附件添加'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                    disabled={smartPasteBusy}
                    onClick={() => {
                      const joinedPaths = smartPaste.files
                        .map((item) => item.path)
                        .join('\n');
                      insertTextIntoComposer(joinedPaths);
                      setSmartPaste(null);
                      showToast('已插入本地文件路径');
                    }}
                  >
                    仅插入路径
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => setSmartPaste(null)}
                  >
                    忽略
                  </Button>
                </div>
              </>
            )}

            {smartPaste.kind === 'image-url' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <ImageIcon className="size-3.5" />
                  </span>
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">检测到图片链接</span>
                    <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                      {formatUrlHostname(smartPaste.url)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                    disabled={smartPasteBusy}
                    onClick={() => void handleSmartPasteFetchImageUrl(smartPaste.url)}
                  >
                    {smartPasteBusy ? '拉取中…' : '拉取为图片附件'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="claw-press h-6.5 rounded-md border-border/80 px-2 text-[11px]"
                    disabled={smartPasteBusy}
                    onClick={() => void handleSmartPasteImageUrlToI2i(smartPaste.url)}
                  >
                    转去 AI 图生图
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => setSmartPaste(null)}
                  >
                    保留链接
                  </Button>
                </div>
              </>
            )}

            {smartPaste.kind === 'web-url' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <GlobeIcon className="size-3.5" />
                  </span>
                  <div className="min-w-0">
                    <span className="font-medium text-foreground">检测到网页链接</span>
                    <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                      {formatUrlHostname(smartPaste.url)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                    disabled={smartPasteBusy}
                    onClick={() => void handleSmartPasteFetchWebUrl(smartPaste.url)}
                  >
                    {smartPasteBusy ? '抓取中…' : '抓取为 @网页上下文'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => setSmartPaste(null)}
                  >
                    保留链接
                  </Button>
                </div>
              </>
            )}

            {smartPaste.kind === 'long-text' && (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    {smartPaste.detectedLanguage ? (
                      <FileCode2Icon className="size-3.5" />
                    ) : (
                      <FileTextIcon className="size-3.5" />
                    )}
                  </span>
                  <span className="truncate font-medium text-foreground tabular-nums">
                    已粘贴大段内容（{smartPaste.lineCount} 行 ·{' '}
                    {(smartPaste.sizeBytes / 1024).toFixed(1)} KB
                    {smartPaste.detectedLanguage ? ` · ${smartPaste.detectedLanguage}` : ''}）
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px]"
                    onClick={() =>
                      handleSmartPasteCollapseLongText(
                        smartPaste.pastedText,
                        smartPaste.detectedLanguage,
                      )
                    }
                  >
                    折叠为文件附件卡片
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-6.5 rounded-md px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    onClick={() => setSmartPaste(null)}
                  >
                    保留在输入框
                  </Button>
                  <button
                    type="button"
                    aria-label="关闭智能粘贴提示"
                    onClick={() => setSmartPaste(null)}
                    className="claw-press flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* 系统语音识别实时字幕预览条 */}
        {voicePhase === 'recording' && voiceInterimText && (
          <div
            data-testid="voice-interim-bar"
            className="claw-panel-enter mb-2 flex items-center gap-2 rounded-xl border border-rose-500/25 bg-popover/95 px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm"
          >
            <span className="size-2 shrink-0 animate-pulse rounded-full bg-rose-500" />
            <span className="min-w-0 flex-1 truncate text-foreground">
              {voiceInterimText}
            </span>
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
                    className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-surface-subtle p-1 pr-1.5 text-[11px] text-foreground transition-colors hover:border-primary/40"
                  >
                    <button
                      type="button"
                      aria-label={`预览附件 ${att.name}`}
                      onClick={() => setPreviewAttachmentId(att.id)}
                      className="claw-press flex min-w-0 items-center gap-1.5 rounded px-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {att.kind === 'image' && att.dataUrl ? (
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          className="size-6 shrink-0 rounded object-cover"
                        />
                      ) : att.kind === 'image' ? (
                        <ImageIcon className="size-3.5 shrink-0 text-primary" />
                      ) : att.kind === 'code' ? (
                        <FileCode2Icon className="size-3.5 shrink-0 text-primary" />
                      ) : (
                        <FileTextIcon className="size-3.5 shrink-0 text-primary" />
                      )}
                      <span className="max-w-36 truncate font-medium">{att.name}</span>
                      {att.sizeBytes > 0 && (
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                          {formatByteSize(att.sizeBytes)}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`移除附件 ${att.name}`}
                      onClick={() => removeAttachmentById(att.id)}
                      className="claw-press rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
              <Popover open={attachMenuOpen} onOpenChange={handleAttachMenuOpenChange}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="添加附件"
                        disabled={isStreaming}
                        className={cn(
                          'claw-press size-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground',
                          attachMenuOpen && 'bg-accent text-accent-foreground',
                        )}
                      >
                        <PaperclipIcon className="size-4" />
                      </Button>
                    </PopoverTrigger>
                  </TooltipTrigger>
                  <TooltipContent>添加附件与剪贴板内容</TooltipContent>
                </Tooltip>

                <PopoverContent
                  data-testid="attachment-menu-popover"
                  align="start"
                  side="top"
                  sideOffset={8}
                  className="claw-panel-enter w-[348px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border/80 bg-popover p-0 shadow-xl"
                >
                  {/* Section A — 智能剪贴板感知区 */}
                  <div className="border-b border-border/70 bg-surface-subtle/70 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-tight text-foreground">
                        <ClipboardIcon className="size-3.5 text-primary" />
                        <span>智能剪贴板</span>
                        {clipboardLoading && (
                          <Loader2Icon className="size-3 animate-spin text-muted-foreground" />
                        )}
                      </div>
                      <button
                        type="button"
                        aria-label="刷新剪贴板"
                        disabled={clipboardLoading || clipboardActionBusy}
                        onClick={() => void refreshClipboardSnapshot({ manual: true })}
                        className="claw-press flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        <RefreshCwIcon
                          className={cn('size-3', clipboardLoading && 'animate-spin')}
                        />
                      </button>
                    </div>

                    {clipboardLoading && !clipboardSnapshot ? (
                      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-xs text-muted-foreground">
                        <Loader2Icon className="size-3.5 animate-spin text-primary" />
                        <span>正在读取剪贴板内容…</span>
                      </div>
                    ) : showClipboardFilesCard && clipboardSnapshot ? (
                      <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
                        <div className="flex items-start gap-2">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <FilesIcon className="size-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-foreground">
                              剪贴板本地文件（{clipboardSnapshot.files.length} 个）
                            </div>
                            <div className="mt-0.5 space-y-0.5 text-[11px] text-muted-foreground">
                              {clipboardSnapshot.files.slice(0, 3).map((file) => (
                                <div
                                  key={file.path}
                                  className="flex items-center justify-between gap-2"
                                >
                                  <span className="truncate">{file.name}</span>
                                  {file.sizeBytes > 0 && (
                                    <span className="shrink-0 font-mono text-[10px] tabular-nums">
                                      {formatByteSize(file.sizeBytes)}
                                    </span>
                                  )}
                                </div>
                              ))}
                              {clipboardSnapshot.files.length > 3 && (
                                <div className="text-[10px] text-muted-foreground/80">
                                  另有 {clipboardSnapshot.files.length - 3} 个文件
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                            disabled={clipboardActionBusy}
                            onClick={() =>
                              void handleClipboardAttachFiles(
                                clipboardSnapshot.files,
                                clipboardSnapshot.image,
                              )
                            }
                          >
                            {clipboardActionBusy
                              ? '正在附加…'
                              : `附加这 ${clipboardSnapshot.files.length} 个文件`}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                            disabled={clipboardActionBusy}
                            onClick={() => {
                              insertTextIntoComposer(
                                clipboardSnapshot.files.map((f) => f.path).join('\n'),
                              );
                              setAttachMenuOpen(false);
                              showToast('已插入剪贴板文件路径');
                            }}
                          >
                            仅插入路径
                          </Button>
                        </div>
                      </div>
                    ) : clipboardSnapshot?.image?.dataUrl ? (
                      <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
                        <div className="flex items-center gap-2.5">
                          <img
                            src={clipboardSnapshot.image.dataUrl}
                            alt={clipboardSnapshot.image.sourceName || '剪贴板图片'}
                            className="size-10 shrink-0 rounded-lg border border-border/70 object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-foreground">
                              剪贴板图片
                            </div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                              {[
                                clipboardSnapshot.image.width &&
                                clipboardSnapshot.image.height
                                  ? `${clipboardSnapshot.image.width}×${clipboardSnapshot.image.height}`
                                  : null,
                                clipboardSnapshot.image.sizeBytes > 0
                                  ? formatByteSize(clipboardSnapshot.image.sizeBytes)
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || clipboardSnapshot.image.sourceName}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                            onClick={() =>
                              handleClipboardAttachImage(clipboardSnapshot.image!)
                            }
                          >
                            添加为图片附件
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="claw-press h-7 rounded-md border-border/80 px-2 text-[11px]"
                            onClick={() =>
                              handleHandoffToMedia(
                                'i2i',
                                clipboardSnapshot.image!.dataUrl,
                              )
                            }
                          >
                            图生图
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="claw-press h-7 rounded-md border-border/80 px-2 text-[11px]"
                            onClick={() =>
                              handleHandoffToMedia(
                                'i2v',
                                clipboardSnapshot.image!.dataUrl,
                              )
                            }
                          >
                            图生视频
                          </Button>
                        </div>
                      </div>
                    ) : clipboardSnapshot?.kind === 'url' &&
                      (clipboardSnapshot.urls[0] || clipboardSnapshot.text) ? (
                      (() => {
                        const targetUrl =
                          clipboardSnapshot.urls[0] ??
                          clipboardSnapshot.text?.trim() ??
                          '';
                        return (
                          <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
                            <div className="flex items-start gap-2">
                              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                {clipboardSnapshot.isImageUrl ? (
                                  <ImageIcon className="size-4" />
                                ) : (
                                  <GlobeIcon className="size-4" />
                                )}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-xs font-medium text-foreground">
                                  {formatUrlHostname(targetUrl)}
                                </div>
                                <div className="truncate font-mono text-[11px] text-muted-foreground">
                                  {targetUrl}
                                </div>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {clipboardSnapshot.isImageUrl ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                                  disabled={clipboardActionBusy}
                                  onClick={() =>
                                    void handleClipboardFetchImageUrl(targetUrl)
                                  }
                                >
                                  {clipboardActionBusy ? '拉取中…' : '拉取为图片附件'}
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                                  disabled={clipboardActionBusy}
                                  onClick={() =>
                                    void handleClipboardFetchWebUrl(targetUrl)
                                  }
                                >
                                  {clipboardActionBusy
                                    ? '抓取中…'
                                    : '抓取网页正文 (@上下文)'}
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                                disabled={clipboardActionBusy}
                                onClick={() => {
                                  insertTextIntoComposer(targetUrl);
                                  setAttachMenuOpen(false);
                                }}
                              >
                                仅插入链接
                              </Button>
                            </div>
                          </div>
                        );
                      })()
                    ) : (clipboardSnapshot?.kind === 'code' ||
                        clipboardSnapshot?.kind === 'long-text') &&
                      clipboardSnapshot.text ? (
                      <div className="space-y-2 rounded-lg border border-border/70 bg-background/90 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-foreground">
                            {clipboardSnapshot.kind === 'code'
                              ? '剪贴板代码片段'
                              : '剪贴板长文本'}
                          </span>
                          <span className="shrink-0 rounded-full bg-primary/12 px-2 py-0.5 font-mono text-[10px] font-medium text-accent-foreground ring-1 ring-primary/20 tabular-nums">
                            {clipboardSnapshot.lineCount} 行 ·{' '}
                            {clipboardSnapshot.detectedLanguage ?? '文本'}
                          </span>
                        </div>
                        <pre className="line-clamp-2 overflow-hidden rounded-md bg-muted/60 px-2 py-1.5 font-mono text-[11px] leading-4 whitespace-pre-wrap text-muted-foreground">
                          {clipboardSnapshot.text}
                        </pre>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            className="claw-press h-7 rounded-md px-2.5 text-[11px]"
                            onClick={() =>
                              handleClipboardAddTextCard(
                                clipboardSnapshot.text!,
                                clipboardSnapshot.detectedLanguage,
                              )
                            }
                          >
                            作为附件卡片添加
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="claw-press h-7 rounded-md border-border/80 px-2.5 text-[11px]"
                            onClick={() => {
                              insertTextIntoComposer(clipboardSnapshot.text!);
                              setAttachMenuOpen(false);
                            }}
                          >
                            粘贴到输入框
                          </Button>
                        </div>
                      </div>
                    ) : clipboardSnapshot?.kind === 'text' &&
                      clipboardSnapshot.text?.trim() ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/90 px-2.5 py-2">
                        <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {clipboardSnapshot.text.trim()}
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="claw-press h-6.5 shrink-0 rounded-md px-2 text-[11px]"
                          onClick={() => {
                            insertTextIntoComposer(clipboardSnapshot.text!);
                            setAttachMenuOpen(false);
                          }}
                        >
                          粘贴到输入框
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={clipboardLoading}
                        onClick={() => void refreshClipboardSnapshot({ manual: true })}
                        className="claw-press h-8 w-full justify-center gap-1.5 rounded-lg border-dashed border-border/80 bg-background/70 text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground"
                      >
                        <ClipboardIcon className="size-3.5 text-primary" />
                        <span>读取剪贴板图片或内容</span>
                      </Button>
                    )}
                  </div>

                  {/* Section B — 分类选择添加方式 */}
                  <div className="p-1.5">
                    <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
                      选择添加方式
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePickAttachmentByCategory('image')}
                      className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <ImageIcon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-foreground">上传图片</div>
                        <div className="text-[10px] text-muted-foreground">
                          PNG · JPG · WebP · GIF
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handlePickAttachmentByCategory('document')}
                      className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <FileSpreadsheetIcon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-foreground">
                          上传文档 / 表格
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          PDF · DOCX · XLSX · CSV · MD · TXT
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handlePickAttachmentByCategory('code')}
                      className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                        <FileCode2Icon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-foreground">
                          上传代码 / 任意文件
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          TS · PY · RS · GO · JSON · SQL 及任意文件
                        </div>
                      </div>
                    </button>

                    <div className="my-1 border-t border-border/60" />

                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        setText((prev) =>
                          prev.endsWith('@')
                            ? prev
                            : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@`,
                        );
                        textareaRef.current?.focus();
                      }}
                      className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        <AtSignIcon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-foreground">
                          引用工作区 / 知识库 (@)
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          工作区文件 · Git 变更 · 知识库 · MCP 资源
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        setUrlInputOpen(true);
                      }}
                      className="claw-press flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/80"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        <GlobeIcon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium text-foreground">
                          抓取网页链接 (URL)
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          提取网页正文并转为 Markdown 注入上下文
                        </div>
                      </div>
                    </button>
                  </div>
                </PopoverContent>
              </Popover>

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

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    size={voicePhase === 'idle' ? 'icon-sm' : 'sm'}
                    variant={voicePhase === 'recording' ? 'outline' : 'ghost'}
                    data-testid="voice-input-trigger"
                    aria-label={voicePhase === 'recording' ? '停止录音' : '语音输入'}
                    disabled={isStreaming || voicePhase === 'transcribing'}
                    onClick={() => void handleVoiceToggle()}
                    className={cn(
                      'claw-press h-8 shrink-0 rounded-xl transition-all',
                      voicePhase === 'idle' &&
                        'size-8 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                      voicePhase === 'recording' &&
                        'gap-1.5 border-rose-500/40 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-600 hover:bg-rose-500/18 hover:text-rose-700 dark:border-rose-400/40 dark:bg-rose-500/15 dark:text-rose-400',
                      voicePhase === 'transcribing' &&
                        'gap-1.5 bg-primary/10 px-2.5 text-xs font-medium text-primary',
                    )}
                  >
                    {voicePhase === 'recording' ? (
                      <>
                        <span
                          data-testid="voice-recording-pulse"
                          className="size-2 animate-pulse rounded-full bg-rose-500 ring-2 ring-rose-500/25"
                        />
                        <span className="font-mono text-[11px] tabular-nums">
                          {formatRecordingDuration(voiceSeconds)}
                        </span>
                      </>
                    ) : voicePhase === 'transcribing' ? (
                      <>
                        <Loader2Icon className="size-3.5 animate-spin" />
                        <span>转写中…</span>
                      </>
                    ) : (
                      <MicIcon className="size-4" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {voicePhase === 'recording'
                    ? '停止并转写'
                    : voicePhase === 'transcribing'
                      ? '正在转写语音…'
                      : '语音输入'}
                </TooltipContent>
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

      {/* 附件预览 Lightbox / 文本检查器 */}
      <Dialog
        open={Boolean(previewAttachment)}
        onOpenChange={(open) => {
          if (!open) setPreviewAttachmentId(null);
        }}
      >
        <DialogContent
          data-testid="attachment-preview-dialog"
          className="max-w-2xl gap-0 overflow-hidden border-border/80 bg-popover p-0 sm:max-w-2xl"
        >
          {previewAttachment && (
            <>
              <DialogHeader className="border-b border-border/70 px-5 pt-5 pb-3.5 text-left">
                <DialogTitle className="flex items-center gap-2 pr-8 text-sm font-semibold">
                  {previewAttachment.kind === 'image' ? (
                    <ImageIcon className="size-4 shrink-0 text-primary" />
                  ) : previewAttachment.kind === 'code' ? (
                    <FileCode2Icon className="size-4 shrink-0 text-primary" />
                  ) : (
                    <FileTextIcon className="size-4 shrink-0 text-primary" />
                  )}
                  <span className="truncate">{previewAttachment.name}</span>
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                    {ATTACHMENT_KIND_LABELS[previewAttachment.kind]}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {formatByteSize(previewAttachment.sizeBytes)}
                  </span>
                  {previewAttachment.extractedText !== undefined && (
                    <span className="font-mono text-[11px] tabular-nums">
                      {previewAttachment.extractedText.length.toLocaleString()} 字符 ·{' '}
                      {previewAttachment.extractedText
                        ? previewAttachment.extractedText.split(/\r?\n/).length
                        : 0}{' '}
                      行
                    </span>
                  )}
                  {previewAttachment.truncated && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      已按上限截断
                    </span>
                  )}
                </DialogDescription>
              </DialogHeader>

              <div className="max-h-[60vh] overflow-auto px-5 py-4">
                {previewAttachment.kind === 'image' && previewAttachment.dataUrl ? (
                  <div className="flex items-center justify-center rounded-xl border border-border/70 bg-surface-subtle p-3">
                    <img
                      src={previewAttachment.dataUrl}
                      alt={previewAttachment.name}
                      className="max-h-[52vh] w-auto rounded-lg object-contain"
                    />
                  </div>
                ) : (
                  <pre className="overflow-x-auto rounded-xl border border-border/70 bg-surface-subtle p-3.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {previewAttachment.extractedText || '（该附件暂无可预览的文本内容）'}
                  </pre>
                )}
              </div>

              <DialogFooter className="flex-row items-center justify-between gap-2 border-t border-border/70 bg-surface-subtle/60 px-5 py-3 sm:justify-between">
                <div className="flex flex-wrap items-center gap-1.5">
                  {previewAttachment.kind === 'image' && previewAttachment.dataUrl && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="claw-press h-7.5 border-border/80 px-2.5 text-xs"
                        onClick={() =>
                          handleHandoffToMedia('i2i', previewAttachment.dataUrl!, [
                            previewAttachment.id,
                          ])
                        }
                      >
                        转去图生图
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="claw-press h-7.5 border-border/80 px-2.5 text-xs"
                        onClick={() =>
                          handleHandoffToMedia('i2v', previewAttachment.dataUrl!, [
                            previewAttachment.id,
                          ])
                        }
                      >
                        转去图生视频
                      </Button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="claw-press h-7.5 gap-1 border-border/80 px-2.5 text-xs"
                    onClick={() => void handleCopyPreviewAttachment(previewAttachment)}
                  >
                    {copiedPreview ? (
                      <>
                        <CheckIcon className="size-3.5 text-emerald-500" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <CopyIcon className="size-3.5" />
                        <span>复制</span>
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="claw-press h-7.5 gap-1 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => {
                      removeAttachmentById(previewAttachment.id);
                      setPreviewAttachmentId(null);
                      showToast(`已移除附件 ${previewAttachment.name}`);
                    }}
                  >
                    <Trash2Icon className="size-3.5" />
                    <span>移除</span>
                  </Button>
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
