/**
 * Claw 多格式会话导出与 2x Retina 长图卡片渲染引擎
 *
 * 支持：
 * 1. 结构化 Markdown (`.md`)：标题、模型、导出时间、可选 `<details>` 思考块与工具调用摘要；
 * 2. 独立单文件 HTML (`.html`)：内嵌浅色/深色主题排版样式、严格 HTML 转义（零 XSS）；
 * 3. 纯前端 HTML5 Canvas 2D 高清 2x 长图 (`.png`)：800px 逻辑宽度 -> 1600px 物理像素，
 *    原生支持中英文混排自动换行、代码块暗色框、思考徽章与单条精选问答 / 全量会话双模式。
 */

import { saveTextFileWithDialog } from '@/lib/file-export';
import { formatModelDisplayLabel } from '@/lib/model-routing';
import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';
import type { ChatMessage, ContentBlock } from '@/types/claude';

export type ConversationExportFormat = 'image' | 'markdown' | 'html';
export type ExportCardTheme = 'light' | 'dark';

export const OPEN_EXPORT_DIALOG_EVENT = 'claw:open-export-dialog' as const;

export interface OpenExportDialogDetail {
  messageId?: string;
  defaultFormat?: ConversationExportFormat;
}

export interface ConversationExportOptions {
  title: string;
  model?: string | null;
  messages: readonly ChatMessage[];
  includeThinking?: boolean;
  includeTools?: boolean;
  theme?: ExportCardTheme;
  exportedAt?: number;
  /** 指定单条消息 ID 时，自动截取对应的单条消息或问答对导出 */
  focusMessageId?: string | null;
}

export interface ExportToolSummary {
  name: string;
  inputPreview: string;
  isError: boolean;
  outputPreview: string;
}

export interface ExtractedMessageExportParts {
  text: string;
  thinking: string;
  hasRedactedThinking: boolean;
  tools: ExportToolSummary[];
  attachmentNames: string[];
}

export interface ScopedExportMessages {
  messages: ChatMessage[];
  isSingleScope: boolean;
}

export interface PngCardRenderResult {
  dataUrl: string;
  blob: Blob | null;
  logicalWidth: number;
  logicalHeight: number;
  physicalWidth: number;
  physicalHeight: number;
  dpr: number;
  truncated: boolean;
}

export interface ExportSaveResult {
  saved: boolean;
  filename: string;
  path?: string;
  method: 'tauri' | 'browser' | 'cancelled';
}

export interface ClipboardCopyResult {
  ok: boolean;
  fallbackReason?: string;
}

const LOGICAL_CARD_WIDTH = 800;
const CARD_DPR = 2;
/** 避免 macOS WKWebView / Chromium 单张 Canvas 超出 16384px 硬件纹理上限 */
const MAX_LOGICAL_CARD_HEIGHT = 7600;
const CARD_OUTER_PADDING = 28;
const CARD_INNER_PADDING = 28;
const MAX_THINKING_EXCERPT_LINES = 6;

interface CardPalette {
  canvasBg: string;
  sheetBg: string;
  sheetBorder: string;
  headerBg: string;
  titleColor: string;
  textColor: string;
  mutedColor: string;
  subtleBorder: string;
  accent: string;
  accentSoftBg: string;
  accentSoftBorder: string;
  accentSoftText: string;
  userBubbleBg: string;
  userBubbleBorder: string;
  userBubbleText: string;
  assistantCardBg: string;
  assistantCardBorder: string;
  codeBg: string;
  codeHeaderBg: string;
  codeBorder: string;
  codeText: string;
  codeLangText: string;
  thinkingBg: string;
  thinkingBorder: string;
  thinkingText: string;
  quoteBar: string;
  footerBg: string;
}

const LIGHT_CARD_PALETTE: CardPalette = {
  canvasBg: '#f7f7f7',
  sheetBg: '#ffffff',
  sheetBorder: '#e8e8e8',
  headerBg: '#fbfbfb',
  titleColor: '#171717',
  textColor: '#222222',
  mutedColor: '#6b7280',
  subtleBorder: '#ebebeb',
  accent: '#044ae9',
  accentSoftBg: '#eff6ff',
  accentSoftBorder: '#bfdbfe',
  accentSoftText: '#1d4ed8',
  userBubbleBg: '#eff6ff',
  userBubbleBorder: '#bfdbfe',
  userBubbleText: '#172554',
  assistantCardBg: '#fafafa',
  assistantCardBorder: '#ececec',
  codeBg: '#161b22',
  codeHeaderBg: '#1f2630',
  codeBorder: '#2a3340',
  codeText: '#e6edf3',
  codeLangText: '#8b949e',
  thinkingBg: '#f4f5f7',
  thinkingBorder: '#e4e6eb',
  thinkingText: '#52525b',
  quoteBar: '#044ae9',
  footerBg: '#fafafa',
};

const DARK_CARD_PALETTE: CardPalette = {
  canvasBg: '#181818',
  sheetBg: '#202020',
  sheetBorder: '#303030',
  headerBg: '#1c1c1c',
  titleColor: '#f5f5f5',
  textColor: '#e5e5e5',
  mutedColor: '#9ca3af',
  subtleBorder: '#2e2e2e',
  accent: '#3b82f6',
  accentSoftBg: '#102140',
  accentSoftBorder: '#1d4ed8',
  accentSoftText: '#93c5fd',
  userBubbleBg: '#102244',
  userBubbleBorder: '#1e40af',
  userBubbleText: '#e0edff',
  assistantCardBg: '#1b1b1b',
  assistantCardBorder: '#2d2d2d',
  codeBg: '#12151a',
  codeHeaderBg: '#191d24',
  codeBorder: '#2a303a',
  codeText: '#e6edf3',
  codeLangText: '#9ca3af',
  thinkingBg: '#262626',
  thinkingBorder: '#363636',
  thinkingText: '#a3a3a3',
  quoteBar: '#3b82f6',
  footerBg: '#1a1a1a',
};

const SANS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';
const MONO_FONT_STACK =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

/** 广播打开导出/分享弹窗的跨组件事件（供 MessageItem / ConversationList 解耦调用）。 */
export function dispatchOpenExportDialog(detail: OpenExportDialogDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<OpenExportDialogDetail>(OPEN_EXPORT_DIALOG_EVENT, {
      detail,
    }),
  );
}

/** 严格 HTML 实体转义，杜绝导出独立网页中的任何 XSS 注入。 */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 格式化导出时间戳（本地 `YYYY-MM-DD HH:mm`）。 */
export function formatExportTimestamp(timestampMs: number): string {
  const safeTs = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now();
  const d = new Date(safeTs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function formatDateCompact(timestampMs: number): string {
  const d = new Date(timestampMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

/** 生成跨平台安全的导出文件名。 */
export function buildExportFilename(
  title: string,
  format: ConversationExportFormat,
  isSingleScope = false,
  exportedAt = Date.now(),
): string {
  const withoutControls = Array.from(title.trim())
    .map((ch) => ((ch.codePointAt(0) ?? 0) < 0x20 ? '-' : ch))
    .join('');
  const base = withoutControls
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const safeBase = base || 'claw-conversation';
  const scopeSuffix = isSingleScope ? '-snippet' : '';
  const dateSuffix = formatDateCompact(exportedAt);
  const ext = format === 'image' ? 'png' : format === 'html' ? 'html' : 'md';
  return `${safeBase}${scopeSuffix}-${dateSuffix}.${ext}`;
}

/** 根据 `focusMessageId` 截取单条精选问答对，或返回整个会话消息序列。 */
export function selectExportMessages(
  messages: readonly ChatMessage[],
  focusMessageId?: string | null,
): ScopedExportMessages {
  if (!focusMessageId) {
    return { messages: [...messages], isSingleScope: false };
  }

  const idx = messages.findIndex((m) => m.id === focusMessageId);
  if (idx === -1) {
    return { messages: [...messages], isSingleScope: false };
  }

  const target = messages[idx]!;
  if (target.role === 'assistant') {
    const parentUser =
      target.parentId
        ? messages.find((m) => m.id === target.parentId && m.role === 'user')
        : undefined;
    const prevMsg = idx > 0 ? messages[idx - 1] : undefined;
    const pairedUser =
      parentUser ?? (prevMsg && prevMsg.role === 'user' ? prevMsg : undefined);
    return {
      messages: pairedUser ? [pairedUser, target] : [target],
      isSingleScope: true,
    };
  }

  const nextMsg = idx + 1 < messages.length ? messages[idx + 1] : undefined;
  return {
    messages: nextMsg && nextMsg.role === 'assistant' ? [target, nextMsg] : [target],
    isSingleScope: true,
  };
}

function summarizeUnknownJson(value: unknown, maxChars = 120): string {
  if (value === null || value === undefined) return '';
  let raw: string;
  if (typeof value === 'string') {
    raw = value;
  } else {
    try {
      raw = JSON.stringify(value);
    } catch {
      raw = String(value);
    }
  }
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, maxChars - 1)}…`;
}

/** 从 `ChatMessage` 提取正文、思考过程、工具调用摘要与附件信息。 */
export function extractMessageExportParts(
  message: ChatMessage,
): ExtractedMessageExportParts {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  let hasRedactedThinking = false;
  const toolUseBlocks: Array<Extract<ContentBlock, { type: 'tool_use' }>> = [];
  const toolResultById = new Map<
    string,
    Extract<ContentBlock, { type: 'tool_result' }>
  >();
  const attachmentNames: string[] = [];

  for (const block of message.content) {
    if (block.type === 'text') {
      if (block.text.trim()) textParts.push(block.text.trim());
    } else if (block.type === 'thinking') {
      if (block.thinking.trim()) thinkingParts.push(block.thinking.trim());
    } else if (block.type === 'redacted_thinking') {
      hasRedactedThinking = true;
    } else if (block.type === 'tool_use') {
      toolUseBlocks.push(block);
    } else if (block.type === 'tool_result') {
      toolResultById.set(block.tool_use_id, block);
    } else if (block.type === 'image') {
      attachmentNames.push(block.name?.trim() || '图片附件');
    }
  }

  if (message.attachments && message.attachments.length > 0) {
    for (const att of message.attachments) {
      if (att.name && !attachmentNames.includes(att.name)) {
        attachmentNames.push(att.name);
      }
    }
  }

  const tools: ExportToolSummary[] = toolUseBlocks.map((use) => {
    const result = toolResultById.get(use.id);
    return {
      name: use.name,
      inputPreview: summarizeUnknownJson(use.input, 100),
      isError: Boolean(result?.is_error),
      outputPreview: result ? summarizeUnknownJson(result.content, 120) : '',
    };
  });

  return {
    text: textParts.join('\n\n'),
    thinking: thinkingParts.join('\n\n'),
    hasRedactedThinking,
    tools,
    attachmentNames,
  };
}

function resolveModelLabel(model?: string | null): string {
  const trimmed = model?.trim();
  if (!trimmed) return 'Claw AI';
  return formatModelDisplayLabel(trimmed);
}

/** 导出会话或精选问答为结构化 Markdown 文档。 */
export function exportConversationToMarkdown(
  options: ConversationExportOptions,
): string {
  const exportedAt = options.exportedAt ?? Date.now();
  const includeThinking = options.includeThinking ?? false;
  const includeTools = options.includeTools ?? true;
  const { messages, isSingleScope } = selectExportMessages(
    options.messages,
    options.focusMessageId,
  );
  const title = options.title.trim() || '未命名会话';
  const modelLabel = resolveModelLabel(options.model);
  const scopeLabel = isSingleScope
    ? `单条精选问答 (${messages.length} 条消息)`
    : `整个会话 (${messages.length} 条消息)`;

  const lines: string[] = [
    `# ${title}`,
    '',
    `- **模型**：${modelLabel}`,
    `- **导出时间**：${formatExportTimestamp(exportedAt)}`,
    `- **导出范围**：${scopeLabel}`,
    '',
    '---',
    '',
  ];

  if (messages.length === 0) {
    lines.push('_当前暂无可导出的对话内容。_', '');
  }

  for (const msg of messages) {
    const parts = extractMessageExportParts(msg);
    const roleLabel =
      msg.role === 'user'
        ? '用户'
        : `Claw · ${resolveModelLabel(msg.model ?? options.model)}`;
    const timeSuffix = msg.createdAt > 0 ? ` · ${formatExportTimestamp(msg.createdAt)}` : '';

    lines.push(`## ${roleLabel}${timeSuffix}`, '');

    if (parts.attachmentNames.length > 0) {
      lines.push(`> 附件：${parts.attachmentNames.join('、')}`, '');
    }

    if (includeThinking && (parts.thinking || parts.hasRedactedThinking)) {
      const thinkingBody =
        parts.thinking || '（思考过程已由模型服务商折叠加密）';
      lines.push(
        '<details>',
        '<summary>深度思考</summary>',
        '',
        thinkingBody,
        '',
        '</details>',
        '',
      );
    }

    if (includeTools && parts.tools.length > 0) {
      lines.push('**工具调用摘要**', '');
      for (const tool of parts.tools) {
        const status = tool.isError ? '失败' : '完成';
        const argsSuffix = tool.inputPreview ? ` · 参数: \`${tool.inputPreview}\`` : '';
        lines.push(`- \`${tool.name}\` (${status})${argsSuffix}`);
      }
      lines.push('');
    }

    if (parts.text) {
      lines.push(parts.text, '');
    } else if (parts.tools.length === 0 && parts.attachmentNames.length === 0) {
      lines.push('_（无文本内容）_', '');
    }

    lines.push('---', '');
  }

  lines.push(`*由 Claw 导出 · ${formatExportTimestamp(exportedAt)}*`);
  return lines.join('\n');
}

function sanitizeSafeHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/**
 * 将 Markdown 行内语法安全渲染为 HTML（先整体转义原始 HTML，杜绝 XSS）。
 */
function renderSafeInlineMarkdownToHtml(rawText: string): string {
  const codeTokens: string[] = [];
  let escaped = escapeHtml(rawText);

  // 先提取行内代码，避免内部星号或括号被误格式化
  escaped = escaped.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const token = `\u0000CODE${codeTokens.length}\u0000`;
    codeTokens.push(`<code class="inline-code">${code}</code>`);
    return token;
  });

  // 安全链接：仅放行 http/https/mailto
  escaped = escaped.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_m, label: string, href: string) => {
      const safeHref = sanitizeSafeHref(href);
      if (!safeHref) return label;
      return `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    },
  );

  escaped = escaped.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  escaped = escaped.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

  for (let i = 0; i < codeTokens.length; i += 1) {
    escaped = escaped.replace(`\u0000CODE${i}\u0000`, codeTokens[i]!);
  }
  return escaped;
}

interface CodeFenceInfo {
  lang: string;
  title?: string;
}

/** 解析代码块围栏 info 字符串（如 `mermaid title="Claw 2.0 Execution Architecture"`）。 */
function parseCodeFenceInfo(rawInfo: string, defaultLang: string): CodeFenceInfo {
  const trimmed = rawInfo.trim();
  if (!trimmed) return { lang: defaultLang };

  const tokenMatch = /^([^\s]+)/.exec(trimmed);
  const rawLang = tokenMatch?.[1] ?? defaultLang;
  const lang = rawLang.replace(/[^a-zA-Z0-9_+#.-]/g, '') || defaultLang;
  const rest = trimmed.slice(rawLang.length).trim();
  if (!rest) return { lang };

  const titleMatch =
    /(?:^|\s)(?:title|filename|name)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(
      rest,
    );
  const extracted = (
    titleMatch?.[1] ??
    titleMatch?.[2] ??
    titleMatch?.[3] ??
    ''
  ).trim();
  return extracted ? { lang, title: extracted } : { lang };
}

/** 按行切分围栏代码块与普通文本，支持完整 info 字符串、属性与多反引号嵌套。 */
function splitMarkdownCodeFences(
  markdown: string,
  defaultLang: string,
): Array<
  | { kind: 'text'; content: string }
  | { kind: 'code'; lang: string; title?: string; content: string }
> {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const segments: Array<
    | { kind: 'text'; content: string }
    | { kind: 'code'; lang: string; title?: string; content: string }
  > = [];
  let textBuffer: string[] = [];
  let inFence = false;
  let fenceMarkerLen = 3;
  let fenceInfo: CodeFenceInfo = { lang: defaultLang };
  let codeBuffer: string[] = [];

  const flushText = () => {
    if (textBuffer.length > 0) {
      segments.push({ kind: 'text', content: textBuffer.join('\n') });
      textBuffer = [];
    }
  };

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ \t]*(`{3,})([^\n]*)$/.exec(line);
      if (openMatch) {
        flushText();
        inFence = true;
        fenceMarkerLen = openMatch[1]!.length;
        fenceInfo = parseCodeFenceInfo(openMatch[2] ?? '', defaultLang);
        codeBuffer = [];
        continue;
      }
      textBuffer.push(line);
    } else {
      const closeMatch = /^[ \t]*(`{3,})[ \t]*$/.exec(line);
      if (closeMatch && closeMatch[1]!.length >= fenceMarkerLen) {
        segments.push({
          kind: 'code',
          lang: fenceInfo.lang,
          ...(fenceInfo.title ? { title: fenceInfo.title } : {}),
          content: codeBuffer.join('\n'),
        });
        inFence = false;
        codeBuffer = [];
        continue;
      }
      codeBuffer.push(line);
    }
  }

  if (inFence) {
    segments.push({
      kind: 'code',
      lang: fenceInfo.lang,
      ...(fenceInfo.title ? { title: fenceInfo.title } : {}),
      content: codeBuffer.join('\n'),
    });
  } else {
    flushText();
  }

  return segments;
}

/**
 * 轻量安全 Markdown -> HTML 转换器：所有原始文本均经过 `escapeHtml`，绝不透传原始 HTML 标签。
 */
function renderSafeMarkdownToHtml(markdown: string): string {
  const segments = splitMarkdownCodeFences(markdown, 'text');
  const htmlBlocks: string[] = [];

  for (const seg of segments) {
    if (seg.kind === 'code') {
      const lang = escapeHtml(seg.lang || 'text');
      const titleSpan = seg.title
        ? `<span class="code-title">${escapeHtml(seg.title)}</span>`
        : '';
      const code = escapeHtml(seg.content.replace(/\n$/, ''));
      htmlBlocks.push(
        `<div class="code-frame"><div class="code-header"><span class="code-lang">${lang}</span>${titleSpan}</div><pre><code>${code}</code></pre></div>`,
      );
      continue;
    }

    const lines = seg.content.split('\n');
    let idx = 0;
    while (idx < lines.length) {
      const line = lines[idx]!;
      const trimmed = line.trim();
      if (!trimmed) {
        idx += 1;
        continue;
      }

      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        const level = Math.min(4, headingMatch[1]!.length);
        htmlBlocks.push(
          `<h${level + 1}>${renderSafeInlineMarkdownToHtml(headingMatch[2]!)}</h${level + 1}>`,
        );
        idx += 1;
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        const quoteLines: string[] = [];
        while (idx < lines.length && /^>\s?/.test(lines[idx]!.trim())) {
          quoteLines.push(lines[idx]!.trim().replace(/^>\s?/, ''));
          idx += 1;
        }
        htmlBlocks.push(
          `<blockquote>${quoteLines.map(renderSafeInlineMarkdownToHtml).join('<br />')}</blockquote>`,
        );
        continue;
      }

      if (/^[-*+]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (idx < lines.length && /^[-*+]\s+/.test(lines[idx]!.trim())) {
          items.push(lines[idx]!.trim().replace(/^[-*+]\s+/, ''));
          idx += 1;
        }
        htmlBlocks.push(
          `<ul>${items.map((it) => `<li>${renderSafeInlineMarkdownToHtml(it)}</li>`).join('')}</ul>`,
        );
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (idx < lines.length && /^\d+\.\s+/.test(lines[idx]!.trim())) {
          items.push(lines[idx]!.trim().replace(/^\d+\.\s+/, ''));
          idx += 1;
        }
        htmlBlocks.push(
          `<ol>${items.map((it) => `<li>${renderSafeInlineMarkdownToHtml(it)}</li>`).join('')}</ol>`,
        );
        continue;
      }

      const paraLines: string[] = [];
      while (
        idx < lines.length &&
        lines[idx]!.trim() !== '' &&
        !/^(#{1,4}\s+|>\s?|[-*+]\s+|\d+\.\s+)/.test(lines[idx]!.trim())
      ) {
        paraLines.push(lines[idx]!);
        idx += 1;
      }
      htmlBlocks.push(
        `<p>${paraLines.map(renderSafeInlineMarkdownToHtml).join('<br />')}</p>`,
      );
    }
  }

  return htmlBlocks.join('\n');
}

/** 导出独立单文件 HTML（内嵌浅色/深色排版 CSS，零外链依赖，严格防 XSS）。 */
export function exportConversationToHtml(
  options: ConversationExportOptions,
): string {
  const exportedAt = options.exportedAt ?? Date.now();
  const includeThinking = options.includeThinking ?? false;
  const includeTools = options.includeTools ?? true;
  const theme: ExportCardTheme = options.theme ?? 'light';
  const palette = theme === 'dark' ? DARK_CARD_PALETTE : LIGHT_CARD_PALETTE;
  const { messages, isSingleScope } = selectExportMessages(
    options.messages,
    options.focusMessageId,
  );
  const title = options.title.trim() || '未命名会话';
  const modelLabel = resolveModelLabel(options.model);
  const scopeLabel = isSingleScope
    ? `精选问答 · ${messages.length} 条`
    : `完整会话 · ${messages.length} 条`;

  const turnsHtml = messages
    .map((msg) => {
      const parts = extractMessageExportParts(msg);
      const isUser = msg.role === 'user';
      const roleLabel = isUser
        ? '用户'
        : `Claw · ${resolveModelLabel(msg.model ?? options.model)}`;
      const timeText = msg.createdAt > 0 ? formatExportTimestamp(msg.createdAt) : '';

      const attachmentHtml =
        parts.attachmentNames.length > 0
          ? `<div class="meta-chips">${parts.attachmentNames
              .map((name) => `<span class="meta-chip">附件 · ${escapeHtml(name)}</span>`)
              .join('')}</div>`
          : '';

      const thinkingHtml =
        includeThinking && (parts.thinking || parts.hasRedactedThinking)
          ? `<details class="thinking-block"><summary>深度思考</summary><div class="thinking-body">${renderSafeMarkdownToHtml(
              parts.thinking || '（思考过程已由模型服务商折叠加密）',
            )}</div></details>`
          : '';

      const toolsHtml =
        includeTools && parts.tools.length > 0
          ? `<div class="tools-box"><div class="tools-title">工具调用摘要</div><ul>${parts.tools
              .map((t) => {
                const status = t.isError ? '失败' : '完成';
                const args = t.inputPreview
                  ? `<span class="tool-args">${escapeHtml(t.inputPreview)}</span>`
                  : '';
                return `<li><code>${escapeHtml(t.name)}</code><span class="tool-status ${t.isError ? 'is-err' : ''}">${status}</span>${args}</li>`;
              })
              .join('')}</ul></div>`
          : '';

      const bodyHtml = parts.text
        ? renderSafeMarkdownToHtml(parts.text)
        : !toolsHtml && !attachmentHtml
          ? '<p class="empty-note">（无文本内容）</p>'
          : '';

      return `<article class="turn ${isUser ? 'turn-user' : 'turn-assistant'}">
  <div class="turn-head">
    <span class="turn-role">${escapeHtml(roleLabel)}</span>
    ${timeText ? `<span class="turn-time">${escapeHtml(timeText)}</span>` : ''}
  </div>
  <div class="turn-card">
    ${attachmentHtml}
    ${thinkingHtml}
    ${toolsHtml}
    <div class="turn-content">${bodyHtml}</div>
  </div>
</article>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="${theme}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — Claw</title>
  <style>
    :root {
      color-scheme: ${theme};
      --bg: ${palette.canvasBg};
      --sheet: ${palette.sheetBg};
      --border: ${palette.sheetBorder};
      --header: ${palette.headerBg};
      --title: ${palette.titleColor};
      --fg: ${palette.textColor};
      --muted: ${palette.mutedColor};
      --accent: ${palette.accent};
      --accent-bg: ${palette.accentSoftBg};
      --accent-border: ${palette.accentSoftBorder};
      --accent-text: ${palette.accentSoftText};
      --user-bg: ${palette.userBubbleBg};
      --user-border: ${palette.userBubbleBorder};
      --user-fg: ${palette.userBubbleText};
      --assistant-bg: ${palette.assistantCardBg};
      --assistant-border: ${palette.assistantCardBorder};
      --code-bg: ${palette.codeBg};
      --code-head: ${palette.codeHeaderBg};
      --code-border: ${palette.codeBorder};
      --code-fg: ${palette.codeText};
      --thinking-bg: ${palette.thinkingBg};
      --thinking-border: ${palette.thinkingBorder};
      --thinking-fg: ${palette.thinkingText};
      --footer: ${palette.footerBg};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 16px 48px;
      background: var(--bg);
      color: var(--fg);
      font-family: ${SANS_FONT_STACK};
      font-size: 15px;
      line-height: 1.72;
      -webkit-font-smoothing: antialiased;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: var(--sheet);
      border: 1px solid var(--border);
      border-radius: 18px;
      overflow: hidden;
      box-shadow: 0 12px 36px rgba(0, 0, 0, ${theme === 'dark' ? '0.35' : '0.06'});
    }
    .doc-header {
      padding: 26px 32px 22px;
      background: var(--header);
      border-bottom: 1px solid var(--border);
    }
    .brand-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
      font-size: 12px;
      font-weight: 600;
      color: var(--accent-text);
      letter-spacing: 0.02em;
    }
    .brand-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--accent);
      display: inline-block;
    }
    .doc-header h1 {
      margin: 0 0 12px;
      font-size: 22px;
      line-height: 1.35;
      color: var(--title);
      letter-spacing: -0.01em;
    }
    .header-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      font-size: 12px;
      color: var(--muted);
    }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 10px;
      border-radius: 999px;
      border: 1px solid var(--accent-border);
      background: var(--accent-bg);
      color: var(--accent-text);
      font-weight: 500;
    }
    .pill-subtle {
      border-color: var(--border);
      background: transparent;
      color: var(--muted);
    }
    .turns {
      padding: 24px 32px;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    .turn {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .turn-user { align-items: flex-end; }
    .turn-assistant { align-items: stretch; }
    .turn-head {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
      padding: 0 4px;
    }
    .turn-role { font-weight: 600; color: var(--title); }
    .turn-card {
      border-radius: 14px;
      padding: 16px 18px;
      border: 1px solid var(--assistant-border);
      background: var(--assistant-bg);
      max-width: 100%;
    }
    .turn-user .turn-card {
      max-width: 84%;
      background: var(--user-bg);
      border-color: var(--user-border);
      color: var(--user-fg);
    }
    .turn-content > :first-child { margin-top: 0; }
    .turn-content > :last-child { margin-bottom: 0; }
    .turn-content p { margin: 0 0 10px; }
    .turn-content h2, .turn-content h3, .turn-content h4, .turn-content h5 {
      margin: 14px 0 8px;
      color: var(--title);
      line-height: 1.4;
    }
    .turn-content ul, .turn-content ol { margin: 0 0 10px; padding-left: 20px; }
    .turn-content li { margin: 4px 0; }
    .turn-content blockquote {
      margin: 10px 0;
      padding: 6px 12px;
      border-left: 3px solid var(--accent);
      color: var(--muted);
    }
    .turn-content a { color: var(--accent-text); text-decoration: underline; }
    .inline-code {
      font-family: ${MONO_FONT_STACK};
      font-size: 0.88em;
      padding: 1px 6px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--thinking-bg);
    }
    .code-frame {
      margin: 12px 0;
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid var(--code-border);
      background: var(--code-bg);
    }
    .code-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 12px;
      font-family: ${MONO_FONT_STACK};
      font-size: 11px;
      color: ${palette.codeLangText};
      background: var(--code-head);
      border-bottom: 1px solid var(--code-border);
    }
    .code-lang {
      text-transform: lowercase;
      flex-shrink: 0;
    }
    .code-title {
      font-family: ${SANS_FONT_STACK};
      font-weight: 500;
      opacity: 0.9;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .code-frame pre {
      margin: 0;
      padding: 12px 14px;
      overflow-x: auto;
      font-family: ${MONO_FONT_STACK};
      font-size: 13px;
      line-height: 1.55;
      color: var(--code-fg);
    }
    .thinking-block {
      margin-bottom: 12px;
      border-radius: 10px;
      border: 1px solid var(--thinking-border);
      background: var(--thinking-bg);
      padding: 8px 12px;
      font-size: 13px;
      color: var(--thinking-fg);
    }
    .thinking-block summary {
      cursor: pointer;
      font-weight: 600;
      user-select: none;
    }
    .thinking-body { margin-top: 8px; }
    .tools-box {
      margin-bottom: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px dashed var(--border);
      font-size: 12.5px;
    }
    .tools-title { font-weight: 600; color: var(--muted); margin-bottom: 6px; }
    .tools-box ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
    .tools-box li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .tools-box code { font-family: ${MONO_FONT_STACK}; font-size: 12px; }
    .tool-status {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--accent-bg);
      color: var(--accent-text);
    }
    .tool-status.is-err { background: rgba(244, 63, 94, 0.14); color: #e11d48; }
    .tool-args { color: var(--muted); font-size: 12px; }
    .meta-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
    .meta-chip {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .empty-note { color: var(--muted); font-style: italic; }
    .doc-footer {
      padding: 16px 32px;
      background: var(--footer);
      border-top: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      color: var(--muted);
    }
    @media (max-width: 640px) {
      .doc-header, .turns, .doc-footer { padding-left: 18px; padding-right: 18px; }
      .turn-user .turn-card { max-width: 96%; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    <header class="doc-header">
      <div class="brand-row"><span class="brand-dot"></span><span>CLAW · AI DESKTOP WORKSTATION</span></div>
      <h1>${escapeHtml(title)}</h1>
      <div class="header-meta">
        <span class="pill">${escapeHtml(modelLabel)}</span>
        <span class="pill pill-subtle">${escapeHtml(scopeLabel)}</span>
        <span>${escapeHtml(formatExportTimestamp(exportedAt))}</span>
      </div>
    </header>
    <section class="turns">
      ${turnsHtml || '<p class="empty-note">当前暂无可导出的对话内容。</p>'}
    </section>
    <footer class="doc-footer">
      <span>由 Claw 导出 · 多 Provider AI 桌面客户端</span>
      <span>${escapeHtml(formatExportTimestamp(exportedAt))}</span>
    </footer>
  </main>
</body>
</html>`;
}

// ─── Canvas 2D 2x Retina 长图卡片渲染 ─────────────────────────────────────────

interface CardSegment {
  kind: 'paragraph' | 'heading' | 'quote' | 'code';
  text: string;
  lang?: string;
  title?: string;
}

function stripInlineMarkdownForCanvas(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt: string) =>
      alt ? `[图片: ${alt}]` : '[图片]',
    )
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

function parseCardContentSegments(markdown: string): CardSegment[] {
  const rawBlocks = splitMarkdownCodeFences(markdown, 'code');
  const segments: CardSegment[] = [];

  const pushProse = (prose: string) => {
    const rawLines = prose.split('\n');
    let paraBuffer: string[] = [];
    const flushPara = () => {
      if (paraBuffer.length > 0) {
        segments.push({
          kind: 'paragraph',
          text: stripInlineMarkdownForCanvas(paraBuffer.join('\n')).trim(),
        });
        paraBuffer = [];
      }
    };

    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        continue;
      }
      const heading = /^#{1,4}\s+(.+)$/.exec(trimmed);
      if (heading) {
        flushPara();
        segments.push({
          kind: 'heading',
          text: stripInlineMarkdownForCanvas(heading[1]!),
        });
        continue;
      }
      if (/^>\s?/.test(trimmed)) {
        flushPara();
        segments.push({
          kind: 'quote',
          text: stripInlineMarkdownForCanvas(trimmed.replace(/^>\s?/, '')),
        });
        continue;
      }
      paraBuffer.push(trimmed.replace(/^[-*+]\s+/, '• '));
    }
    flushPara();
  };

  for (const block of rawBlocks) {
    if (block.kind === 'code') {
      segments.push({
        kind: 'code',
        lang: block.lang || 'code',
        ...(block.title ? { title: block.title } : {}),
        text: block.content.replace(/\n$/, ''),
      });
    } else {
      pushProse(block.content);
    }
  }

  return segments.filter((seg) => seg.text.length > 0);
}

function isCjkChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

function measureTextWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  fallbackCharPx: number,
): number {
  const measured =
    typeof ctx.measureText === 'function' ? ctx.measureText(text)?.width ?? 0 : 0;
  if (measured > 0) return measured;
  // 兼容 JSDOM 或测试 mock 未实现精确字体度量的场景
  let width = 0;
  for (const ch of Array.from(text)) {
    width += isCjkChar(ch) ? fallbackCharPx : fallbackCharPx * 0.56;
  }
  return width;
}

/**
 * 中英文混排自动换行算法：
 * - 尊重显式换行符；
 * - 英文单词优先按空格边界断行，超长单词/URL 与 CJK 字符按字符安全断行不溢出。
 */
export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fallbackCharPx = 14,
): string[] {
  const lines: string[] = [];
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');

  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }

    // 把段落拆为「单个 CJK 字符 / 连续非空白 Latin 词 / 空白段」令牌
    const tokens = para.match(/[\u3000-\u9fff\uff00-\uffef]|\s+|[^\s\u3000-\u9fff\uff00-\uffef]+/g) ?? [para];
    let current = '';

    for (const token of tokens) {
      const candidate = current ? `${current}${token}` : token.trimStart();
      if (!candidate) continue;

      if (measureTextWidth(ctx, candidate, fallbackCharPx) <= maxWidth) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current.trimEnd());
        current = '';
      }

      const trimmedToken = token.trimStart();
      if (!trimmedToken) continue;

      if (measureTextWidth(ctx, trimmedToken, fallbackCharPx) <= maxWidth) {
        current = trimmedToken;
      } else {
        // 超长单词 / 代码标识符 / URL：逐字符折行
        let chunk = '';
        for (const ch of Array.from(trimmedToken)) {
          const nextChunk = `${chunk}${ch}`;
          if (chunk && measureTextWidth(ctx, nextChunk, fallbackCharPx) > maxWidth) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk = nextChunk;
          }
        }
        current = chunk;
      }
    }

    if (current) {
      lines.push(current.trimEnd());
    }
  }

  return lines.length > 0 ? lines : [''];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

interface LaidOutSegment {
  kind: CardSegment['kind'];
  lang?: string;
  title?: string;
  lines: string[];
  height: number;
}

interface LaidOutTurn {
  role: ChatMessage['role'];
  roleLabel: string;
  timeText: string;
  thinkingSummary: string | null;
  thinkingLines: string[];
  toolBadgeText: string | null;
  attachmentText: string | null;
  segments: LaidOutSegment[];
  bubbleWidth: number;
  bubbleHeight: number;
  totalHeight: number;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const mimeMatch = /^data:([^;]+);base64$/i.exec(header);
    const mime = mimeMatch?.[1] ?? 'image/png';
    const binary = atob(dataUrl.slice(commaIdx + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

async function canvasToPngBlob(
  canvas: HTMLCanvasElement,
  fallbackDataUrl: string,
): Promise<Blob | null> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((res) => resolve(res), 'image/png');
      } catch {
        resolve(null);
      }
    });
    if (blob) return blob;
  }
  return dataUrlToBlob(fallbackDataUrl);
}

/**
 * 使用纯 HTML5 Canvas 2D 渲染高清 2x Retina 分享长图（800px 逻辑宽 -> 1600px 物理宽）。
 */
export async function renderConversationToPngCard(
  options: ConversationExportOptions,
): Promise<PngCardRenderResult> {
  if (typeof document === 'undefined') {
    throw new Error('当前环境缺少 DOM Canvas 支持，无法渲染分享长图');
  }

  const exportedAt = options.exportedAt ?? Date.now();
  const includeThinking = options.includeThinking ?? false;
  const includeTools = options.includeTools ?? true;
  const theme: ExportCardTheme = options.theme ?? 'light';
  const palette = theme === 'dark' ? DARK_CARD_PALETTE : LIGHT_CARD_PALETTE;
  const { messages, isSingleScope } = selectExportMessages(
    options.messages,
    options.focusMessageId,
  );
  const title = options.title.trim() || '未命名会话';
  const modelLabel = resolveModelLabel(options.model);
  const dateLabel = formatExportTimestamp(exportedAt);
  const scopeLabel = isSingleScope
    ? '单条精选问答'
    : `共 ${messages.length} 条消息`;

  const scratchCanvas = document.createElement('canvas');
  const measureCtx = scratchCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('无法初始化 2D Canvas 渲染上下文');
  }

  const sheetWidth = LOGICAL_CARD_WIDTH - CARD_OUTER_PADDING * 2;
  const contentWidth = sheetWidth - CARD_INNER_PADDING * 2;

  // 1) 计算头部排版
  measureCtx.font = `700 22px ${SANS_FONT_STACK}`;
  const titleLines = wrapCanvasText(measureCtx, title, contentWidth, 22);
  const headerHeight = 26 + 22 + titleLines.length * 30 + 12 + 26 + 22;

  // 2) 计算每条消息块排版
  const laidOutTurns: LaidOutTurn[] = [];
  for (const msg of messages) {
    const parts = extractMessageExportParts(msg);
    const isUser = msg.role === 'user';
    const roleLabel = isUser
      ? '用户'
      : `Claw · ${resolveModelLabel(msg.model ?? options.model)}`;
    const timeText = msg.createdAt > 0 ? formatExportTimestamp(msg.createdAt) : '';

    const maxBubbleWidth = isUser ? Math.round(contentWidth * 0.82) : contentWidth;
    const bubblePadX = 18;
    const bubblePadY = 15;
    const textMaxWidth = maxBubbleWidth - bubblePadX * 2;

    let thinkingSummary: string | null = null;
    let thinkingLines: string[] = [];
    if (includeThinking && (parts.thinking || parts.hasRedactedThinking)) {
      const charCount = parts.thinking.length;
      thinkingSummary = charCount > 0 ? `深度思考 · ${charCount} 字` : '深度思考 · 已折叠';
      if (parts.thinking) {
        measureCtx.font = `400 12.5px ${SANS_FONT_STACK}`;
        const wrapped = wrapCanvasText(
          measureCtx,
          parts.thinking,
          textMaxWidth - 20,
          12.5,
        );
        if (wrapped.length > MAX_THINKING_EXCERPT_LINES) {
          thinkingLines = [
            ...wrapped.slice(0, MAX_THINKING_EXCERPT_LINES - 1),
            `${wrapped[MAX_THINKING_EXCERPT_LINES - 1]!.slice(0, 34)}…`,
          ];
        } else {
          thinkingLines = wrapped;
        }
      }
    }

    const toolBadgeText =
      includeTools && parts.tools.length > 0
        ? `工具调用：${parts.tools.map((t) => t.name).join(' · ')}`
        : null;

    const attachmentText =
      parts.attachmentNames.length > 0
        ? `附件：${parts.attachmentNames.join('、')}`
        : null;

    const rawSegments = parts.text
      ? parseCardContentSegments(parts.text)
      : !toolBadgeText && !attachmentText
        ? [{ kind: 'paragraph' as const, text: '（无文本内容）' }]
        : [];

    const laidOutSegments: LaidOutSegment[] = [];
    let maxMeasuredLineWidth = 0;

    for (const seg of rawSegments) {
      if (seg.kind === 'code') {
        measureCtx.font = `400 12.5px ${MONO_FONT_STACK}`;
        const codeLines = wrapCanvasText(
          measureCtx,
          seg.text,
          textMaxWidth - 24,
          12.5,
        );
        maxMeasuredLineWidth = textMaxWidth;
        laidOutSegments.push({
          kind: 'code',
          lang: seg.lang || 'code',
          ...(seg.title ? { title: seg.title } : {}),
          lines: codeLines,
          height: 26 + 10 + codeLines.length * 19 + 10,
        });
      } else if (seg.kind === 'heading') {
        measureCtx.font = `600 16px ${SANS_FONT_STACK}`;
        const lines = wrapCanvasText(measureCtx, seg.text, textMaxWidth, 16);
        for (const l of lines) {
          maxMeasuredLineWidth = Math.max(
            maxMeasuredLineWidth,
            measureTextWidth(measureCtx, l, 16),
          );
        }
        laidOutSegments.push({
          kind: 'heading',
          lines,
          height: lines.length * 24 + 4,
        });
      } else if (seg.kind === 'quote') {
        measureCtx.font = `400 13.5px ${SANS_FONT_STACK}`;
        const lines = wrapCanvasText(measureCtx, seg.text, textMaxWidth - 16, 13.5);
        for (const l of lines) {
          maxMeasuredLineWidth = Math.max(
            maxMeasuredLineWidth,
            measureTextWidth(measureCtx, l, 13.5) + 16,
          );
        }
        laidOutSegments.push({
          kind: 'quote',
          lines,
          height: lines.length * 21 + 6,
        });
      } else {
        measureCtx.font = `400 14.5px ${SANS_FONT_STACK}`;
        const lines = wrapCanvasText(measureCtx, seg.text, textMaxWidth, 14.5);
        for (const l of lines) {
          maxMeasuredLineWidth = Math.max(
            maxMeasuredLineWidth,
            measureTextWidth(measureCtx, l, 14.5),
          );
        }
        laidOutSegments.push({
          kind: 'paragraph',
          lines,
          height: lines.length * 23,
        });
      }
    }

    let innerHeight = bubblePadY * 2;
    if (attachmentText) innerHeight += 24;
    if (thinkingSummary) {
      innerHeight += 28 + (thinkingLines.length > 0 ? thinkingLines.length * 18 + 10 : 0) + 10;
    }
    if (toolBadgeText) innerHeight += 26 + 8;
    for (let i = 0; i < laidOutSegments.length; i += 1) {
      innerHeight += laidOutSegments[i]!.height;
      if (i < laidOutSegments.length - 1) innerHeight += 10;
    }

    const bubbleWidth = isUser
      ? Math.max(
          140,
          Math.min(maxBubbleWidth, Math.ceil(maxMeasuredLineWidth) + bubblePadX * 2 + 8),
        )
      : maxBubbleWidth;

    const roleHeaderHeight = 22;
    laidOutTurns.push({
      role: msg.role,
      roleLabel,
      timeText,
      thinkingSummary,
      thinkingLines,
      toolBadgeText,
      attachmentText,
      segments: laidOutSegments,
      bubbleWidth,
      bubbleHeight: Math.max(48, innerHeight),
      totalHeight: roleHeaderHeight + Math.max(48, innerHeight),
    });
  }

  // 3) 计算总高度并按安全纹理上限裁剪
  const bodyTopPadding = 24;
  const bodyBottomPadding = 24;
  const turnGap = 18;
  const footerHeight = 58;
  const emptyBodyHeight = 96;

  let bodyHeight = bodyTopPadding + bodyBottomPadding;
  const renderedTurns: LaidOutTurn[] = [];
  let truncated = false;
  let omittedCount = 0;

  if (laidOutTurns.length === 0) {
    bodyHeight += emptyBodyHeight;
  } else {
    for (let i = 0; i < laidOutTurns.length; i += 1) {
      const turn = laidOutTurns[i]!;
      const projected =
        CARD_OUTER_PADDING * 2 +
        headerHeight +
        bodyHeight +
        turn.totalHeight +
        (renderedTurns.length > 0 ? turnGap : 0) +
        footerHeight +
        48;
      if (renderedTurns.length > 0 && projected > MAX_LOGICAL_CARD_HEIGHT) {
        truncated = true;
        omittedCount = laidOutTurns.length - i;
        break;
      }
      if (renderedTurns.length > 0) bodyHeight += turnGap;
      bodyHeight += turn.totalHeight;
      renderedTurns.push(turn);
    }
    if (truncated) {
      bodyHeight += 42;
    }
  }

  const sheetHeight = headerHeight + bodyHeight + footerHeight;
  const logicalHeight = CARD_OUTER_PADDING * 2 + sheetHeight;
  const physicalWidth = LOGICAL_CARD_WIDTH * CARD_DPR;
  const physicalHeight = logicalHeight * CARD_DPR;

  // 4) 正式绘制 2x 高清长图
  const canvas = document.createElement('canvas');
  canvas.width = physicalWidth;
  canvas.height = physicalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法初始化 2D Canvas 绘制上下文');
  }

  ctx.scale(CARD_DPR, CARD_DPR);
  ctx.textBaseline = 'top';

  // 外层画布底色
  ctx.fillStyle = palette.canvasBg;
  ctx.fillRect(0, 0, LOGICAL_CARD_WIDTH, logicalHeight);

  // 主卡片容器
  const sheetX = CARD_OUTER_PADDING;
  const sheetY = CARD_OUTER_PADDING;
  drawRoundedRect(ctx, sheetX, sheetY, sheetWidth, sheetHeight, 18);
  ctx.fillStyle = palette.sheetBg;
  ctx.fill();
  ctx.strokeStyle = palette.sheetBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 头部背景区域（裁剪在卡片内圆角）
  ctx.save();
  drawRoundedRect(ctx, sheetX, sheetY, sheetWidth, sheetHeight, 18);
  ctx.clip();

  ctx.fillStyle = palette.headerBg;
  ctx.fillRect(sheetX, sheetY, sheetWidth, headerHeight);

  // 顶部分割线
  ctx.fillStyle = palette.subtleBorder;
  ctx.fillRect(sheetX, sheetY + headerHeight - 1, sheetWidth, 1);

  // 头部品牌标徽
  const contentX = sheetX + CARD_INNER_PADDING;
  let cursorY = sheetY + 24;

  ctx.beginPath();
  ctx.arc(contentX + 5, cursorY + 7, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();

  ctx.font = `700 12px ${SANS_FONT_STACK}`;
  ctx.fillStyle = palette.accentSoftText;
  ctx.fillText('CLAW · AI WORKSTATION', contentX + 16, cursorY);
  cursorY += 24;

  // 标题文本
  ctx.font = `700 22px ${SANS_FONT_STACK}`;
  ctx.fillStyle = palette.titleColor;
  for (const line of titleLines) {
    ctx.fillText(line, contentX, cursorY);
    cursorY += 30;
  }
  cursorY += 10;

  // Model Pill + 范围 + 日期
  ctx.font = `600 11.5px ${SANS_FONT_STACK}`;
  const pillPadX = 10;
  const pillWidth = Math.ceil(measureTextWidth(ctx, modelLabel, 11.5)) + pillPadX * 2;
  drawRoundedRect(ctx, contentX, cursorY, pillWidth, 24, 12);
  ctx.fillStyle = palette.accentSoftBg;
  ctx.fill();
  ctx.strokeStyle = palette.accentSoftBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = palette.accentSoftText;
  ctx.fillText(modelLabel, contentX + pillPadX, cursorY + 5);

  ctx.font = `400 12px ${SANS_FONT_STACK}`;
  ctx.fillStyle = palette.mutedColor;
  ctx.fillText(`${scopeLabel}  ·  ${dateLabel}`, contentX + pillWidth + 12, cursorY + 5);

  // 正文消息列表
  let turnY = sheetY + headerHeight + bodyTopPadding;

  if (renderedTurns.length === 0) {
    ctx.font = `400 14px ${SANS_FONT_STACK}`;
    ctx.fillStyle = palette.mutedColor;
    ctx.fillText('当前暂无可导出的对话内容。', contentX, turnY + 24);
  } else {
    for (const turn of renderedTurns) {
      const isUser = turn.role === 'user';
      const bubbleX = isUser
        ? contentX + contentWidth - turn.bubbleWidth
        : contentX;

      // 角色标题行
      ctx.font = `600 12px ${SANS_FONT_STACK}`;
      ctx.fillStyle = palette.mutedColor;
      const headLabel = turn.timeText
        ? `${turn.roleLabel} · ${turn.timeText}`
        : turn.roleLabel;
      if (isUser) {
        const w = measureTextWidth(ctx, headLabel, 12);
        ctx.fillText(headLabel, contentX + contentWidth - w, turnY);
      } else {
        ctx.fillText(headLabel, contentX + 2, turnY);
      }

      const bubbleY = turnY + 22;
      drawRoundedRect(ctx, bubbleX, bubbleY, turn.bubbleWidth, turn.bubbleHeight, 14);
      ctx.fillStyle = isUser ? palette.userBubbleBg : palette.assistantCardBg;
      ctx.fill();
      ctx.strokeStyle = isUser ? palette.userBubbleBorder : palette.assistantCardBorder;
      ctx.lineWidth = 1;
      ctx.stroke();

      let innerY = bubbleY + 15;
      const innerX = bubbleX + 18;
      const innerW = turn.bubbleWidth - 36;

      if (turn.attachmentText) {
        ctx.font = `500 11.5px ${SANS_FONT_STACK}`;
        ctx.fillStyle = palette.mutedColor;
        ctx.fillText(turn.attachmentText, innerX, innerY);
        innerY += 24;
      }

      if (turn.thinkingSummary) {
        const boxH =
          26 + (turn.thinkingLines.length > 0 ? turn.thinkingLines.length * 18 + 8 : 0);
        drawRoundedRect(ctx, innerX, innerY, innerW, boxH, 9);
        ctx.fillStyle = palette.thinkingBg;
        ctx.fill();
        ctx.strokeStyle = palette.thinkingBorder;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = `600 11.5px ${SANS_FONT_STACK}`;
        ctx.fillStyle = palette.thinkingText;
        ctx.fillText(turn.thinkingSummary, innerX + 10, innerY + 7);

        if (turn.thinkingLines.length > 0) {
          ctx.font = `400 12.5px ${SANS_FONT_STACK}`;
          let ty = innerY + 28;
          for (const tl of turn.thinkingLines) {
            ctx.fillText(tl, innerX + 10, ty);
            ty += 18;
          }
        }
        innerY += boxH + 10;
      }

      if (turn.toolBadgeText) {
        drawRoundedRect(ctx, innerX, innerY, innerW, 24, 8);
        ctx.fillStyle = palette.accentSoftBg;
        ctx.fill();
        ctx.strokeStyle = palette.accentSoftBorder;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = `500 11.5px ${SANS_FONT_STACK}`;
        ctx.fillStyle = palette.accentSoftText;
        ctx.fillText(turn.toolBadgeText, innerX + 10, innerY + 5);
        innerY += 34;
      }

      for (let segIdx = 0; segIdx < turn.segments.length; segIdx += 1) {
        const seg = turn.segments[segIdx]!;
        if (seg.kind === 'code') {
          drawRoundedRect(ctx, innerX, innerY, innerW, seg.height, 10);
          ctx.fillStyle = palette.codeBg;
          ctx.fill();
          ctx.strokeStyle = palette.codeBorder;
          ctx.lineWidth = 1;
          ctx.stroke();

          // 代码块顶栏
          ctx.save();
          drawRoundedRect(ctx, innerX, innerY, innerW, seg.height, 10);
          ctx.clip();
          ctx.fillStyle = palette.codeHeaderBg;
          ctx.fillRect(innerX, innerY, innerW, 26);
          ctx.restore();

          ctx.font = `600 11px ${MONO_FONT_STACK}`;
          ctx.fillStyle = palette.codeLangText;
          const codeHeaderLabel = seg.title
            ? `${(seg.lang || 'code').toLowerCase()} · ${seg.title}`
            : (seg.lang || 'code').toLowerCase();
          const clippedHeader = wrapCanvasText(
            ctx,
            codeHeaderLabel,
            innerW - 24,
            11,
          )[0] ?? codeHeaderLabel;
          ctx.fillText(clippedHeader, innerX + 12, innerY + 7);

          ctx.font = `400 12.5px ${MONO_FONT_STACK}`;
          ctx.fillStyle = palette.codeText;
          let cy = innerY + 34;
          for (const codeLine of seg.lines) {
            ctx.fillText(codeLine, innerX + 12, cy);
            cy += 19;
          }
        } else if (seg.kind === 'heading') {
          ctx.font = `600 16px ${SANS_FONT_STACK}`;
          ctx.fillStyle = palette.titleColor;
          let hy = innerY;
          for (const l of seg.lines) {
            ctx.fillText(l, innerX, hy);
            hy += 24;
          }
        } else if (seg.kind === 'quote') {
          ctx.fillStyle = palette.quoteBar;
          ctx.fillRect(innerX, innerY + 2, 3, Math.max(16, seg.height - 6));
          ctx.font = `400 13.5px ${SANS_FONT_STACK}`;
          ctx.fillStyle = palette.mutedColor;
          let qy = innerY;
          for (const l of seg.lines) {
            ctx.fillText(l, innerX + 12, qy);
            qy += 21;
          }
        } else {
          ctx.font = `400 14.5px ${SANS_FONT_STACK}`;
          ctx.fillStyle = isUser ? palette.userBubbleText : palette.textColor;
          let py = innerY;
          for (const l of seg.lines) {
            ctx.fillText(l, innerX, py);
            py += 23;
          }
        }

        innerY += seg.height;
        if (segIdx < turn.segments.length - 1) innerY += 10;
      }

      turnY += turn.totalHeight + turnGap;
    }

    if (truncated && omittedCount > 0) {
      ctx.font = `500 12px ${SANS_FONT_STACK}`;
      ctx.fillStyle = palette.mutedColor;
      ctx.fillText(
        `内容较长，已折叠后续 ${omittedCount} 条消息（可导出 Markdown / HTML 查看完整记录）`,
        contentX,
        turnY + 4,
      );
    }
  }

  // 底部品牌页脚
  const footerY = sheetY + sheetHeight - footerHeight;
  ctx.fillStyle = palette.footerBg;
  ctx.fillRect(sheetX, footerY, sheetWidth, footerHeight);
  ctx.fillStyle = palette.subtleBorder;
  ctx.fillRect(sheetX, footerY, sheetWidth, 1);

  ctx.beginPath();
  ctx.arc(contentX + 5, footerY + 29, 4, 0, Math.PI * 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();

  ctx.font = `600 12.5px ${SANS_FONT_STACK}`;
  ctx.fillStyle = palette.titleColor;
  ctx.fillText('Claw', contentX + 15, footerY + 22);

  ctx.font = `400 12px ${SANS_FONT_STACK}`;
  ctx.fillStyle = palette.mutedColor;
  ctx.fillText('多 Provider AI 桌面工作台', contentX + 54, footerY + 22);

  const rightBrand = `${dateLabel} · 2x HD`;
  const rightW = measureTextWidth(ctx, rightBrand, 12);
  ctx.fillText(rightBrand, contentX + contentWidth - rightW, footerY + 22);

  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  const blob = await canvasToPngBlob(canvas, dataUrl);

  return {
    dataUrl,
    blob,
    logicalWidth: LOGICAL_CARD_WIDTH,
    logicalHeight,
    physicalWidth,
    physicalHeight,
    dpr: CARD_DPR,
    truncated,
  };
}

// ─── 文件保存与剪贴板写入 ─────────────────────────────────────────────────────

function triggerBrowserPngDownload(
  dataUrl: string,
  blob: Blob | null,
  filename: string,
): boolean {
  if (typeof document === 'undefined') return false;
  const useObjectUrl =
    blob !== null &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function';
  const href = useObjectUrl ? URL.createObjectURL(blob) : dataUrl;
  try {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } finally {
    if (useObjectUrl) {
      URL.revokeObjectURL(href);
    }
  }
}

/** 统一保存 Markdown / HTML 文本文件（Tauri 弹出原生保存对话框，浏览器自动下载）。 */
export async function saveExportedTextFile(params: {
  title: string;
  format: 'markdown' | 'html';
  content: string;
  isSingleScope?: boolean;
  exportedAt?: number;
}): Promise<ExportSaveResult> {
  const filename = buildExportFilename(
    params.title,
    params.format,
    params.isSingleScope,
    params.exportedAt,
  );
  const filters =
    params.format === 'html'
      ? [{ name: 'HTML 独立网页', extensions: ['html', 'htm'] }]
      : [{ name: 'Markdown 文档', extensions: ['md', 'markdown'] }];

  const saved = await saveTextFileWithDialog({
    defaultPath: filename,
    content: params.content,
    filters,
  });

  if (!saved) {
    return { saved: false, filename, method: 'cancelled' };
  }
  return {
    saved: true,
    filename,
    method: isTauriRuntime() ? 'tauri' : 'browser',
  };
}

/** 统一保存 PNG 分享长图（Tauri 优先走 Rust `save_media_to_disk`，失败或浏览器模式降级 `<a download>`）。 */
export async function saveExportedPngFile(params: {
  title: string;
  dataUrl: string;
  blob: Blob | null;
  isSingleScope?: boolean;
  exportedAt?: number;
}): Promise<ExportSaveResult> {
  const filename = buildExportFilename(
    params.title,
    'image',
    params.isSingleScope,
    params.exportedAt,
  );

  if (isTauriRuntime()) {
    try {
      const savedPath = await tauriInvoke<string>('save_media_to_disk', {
        urlOrData: params.dataUrl,
        suggestedName: filename,
      });
      return { saved: true, filename, path: savedPath, method: 'tauri' };
    } catch (err) {
      console.warn(
        '[conversation-export] save_media_to_disk failed, falling back to browser download:',
        err,
      );
    }
  }

  const ok = triggerBrowserPngDownload(params.dataUrl, params.blob, filename);
  return {
    saved: ok,
    filename,
    method: ok ? 'browser' : 'cancelled',
  };
}

/** 将生成的 PNG Blob 写入系统剪贴板；若环境不支持 `ClipboardItem` 则返回优雅降级提示。 */
export async function copyPngBlobToClipboard(
  blob: Blob | null,
): Promise<ClipboardCopyResult> {
  if (!blob) {
    return {
      ok: false,
      fallbackReason: '图片数据尚未就绪，请稍候或点击「导出保存」下载 PNG 文件',
    };
  }

  const clipboard =
    typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  const ClipboardItemCtor =
    typeof globalThis !== 'undefined'
      ? (globalThis as unknown as { ClipboardItem?: typeof ClipboardItem })
          .ClipboardItem
      : undefined;

  if (!clipboard || typeof clipboard.write !== 'function' || !ClipboardItemCtor) {
    return {
      ok: false,
      fallbackReason: '当前环境不支持直接复制图片，请点击「导出保存」下载 PNG 文件',
    };
  }

  try {
    await clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
    return { ok: true };
  } catch {
    return {
      ok: false,
      fallbackReason: '剪贴板写入图片被系统拒绝，请点击「导出保存」下载 PNG 文件',
    };
  }
}

/** 复制 Markdown / HTML 文本到系统剪贴板。 */
export async function copyExportTextToClipboard(
  text: string,
): Promise<ClipboardCopyResult> {
  const clipboard =
    typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return { ok: true };
    } catch {
      // 继续尝试 execCommand 降级
    }
  }

  if (typeof document !== 'undefined') {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      const ok = document.execCommand('copy');
      if (ok) return { ok: true };
    } catch {
      // fall through
    } finally {
      document.body.removeChild(textarea);
    }
  }

  return {
    ok: false,
    fallbackReason: '当前环境无法访问剪贴板，请直接点击「导出保存」',
  };
}
