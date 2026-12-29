/**
 * Artifact 自动识别与版本递增引擎 (Claw 2.0)
 *
 * 从助手输出的代码块或 `create_artifact` 工具调用中提取可渲染的
 * HTML / React / SVG / Mermaid / CSV / Markdown / Code Artifact，
 * 并按 `(conversationId, title, kind)` 自动计算递增版本号。
 */

import type { ArtifactInput, ArtifactItem, ArtifactKind } from '@/types/workstation';

const FENCED_BLOCK_REGEX = /```([^\n`]*)\n([\s\S]*?)```/g;

const VALID_KINDS: ReadonlySet<ArtifactKind> = new Set([
  'html',
  'react',
  'svg',
  'mermaid',
  'markdown',
  'code',
  'csv',
]);

/** 从语言标识与正文内容推断 Artifact 渲染类型。 */
export function inferArtifactKind(language?: string | null, content = ''): ArtifactKind {
  const lang = (language ?? '').trim().toLowerCase();
  const trimmed = content.trim();

  if (lang === 'mermaid') return 'mermaid';
  if (lang === 'svg' || (lang === 'xml' && trimmed.startsWith('<svg'))) return 'svg';
  if (lang === 'html' || lang === 'htm') return 'html';
  if (lang === 'jsx' || lang === 'tsx' || lang === 'react') return 'react';
  if (lang === 'csv') return 'csv';
  if (lang === 'markdown' || lang === 'md') return 'markdown';

  if (trimmed.startsWith('<svg') && trimmed.includes('</svg>')) return 'svg';
  if (/^<!doctype\s+html/i.test(trimmed) || trimmed.startsWith('<html')) return 'html';

  return 'code';
}

interface ParsedFenceHeader {
  language: string;
  title?: string;
  explicitArtifact: boolean;
}

function parseFenceHeader(rawHeader: string): ParsedFenceHeader {
  const header = rawHeader.trim();
  if (!header) return { language: '', explicitArtifact: false };

  const titleMatch = /(?:title|artifact)=["']([^"']+)["']/i.exec(header);
  const firstToken = header.split(/\s+/)[0] ?? '';
  const language = firstToken.includes('=') ? '' : firstToken.toLowerCase();
  const explicitArtifact = Boolean(titleMatch) || /\bartifact\b/i.test(header);

  return {
    language,
    title: titleMatch?.[1]?.trim(),
    explicitArtifact,
  };
}

function isSubstantialVisualBlock(
  kind: ArtifactKind,
  content: string,
  explicitArtifact: boolean,
): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  if (explicitArtifact) return true;

  switch (kind) {
    case 'mermaid':
      return trimmed.split('\n').length >= 2;
    case 'svg':
      return trimmed.includes('<svg') && trimmed.includes('</svg>');
    case 'html':
      return (
        /^<!doctype\s+html/i.test(trimmed) ||
        trimmed.includes('<html') ||
        (trimmed.includes('<div') && trimmed.length >= 160)
      );
    case 'react':
      return (
        (trimmed.includes('export default') || /function\s+[A-Z]\w*/.test(trimmed)) &&
        trimmed.includes('<') &&
        trimmed.length >= 120
      );
    case 'csv': {
      const lines = trimmed.split('\n').filter((line) => line.trim().length > 0);
      return lines.length >= 3 && lines[0]!.includes(',');
    }
    case 'markdown':
      // 仅在显式标注 title/artifact 时把 markdown 升级为独立 Artifact，避免误抓普通文档示例
      return false;
    case 'code':
      return false;
  }
}

function defaultTitleForKind(kind: ArtifactKind, index: number, content: string): string {
  if (kind === 'html') {
    const titleMatch = /<title>([^<]+)<\/title>/i.exec(content);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    return index === 0 ? 'HTML Preview' : `HTML Preview ${index + 1}`;
  }
  if (kind === 'react') {
    const fnMatch = /(?:export\s+default\s+function|function|const)\s+([A-Z]\w*)/.exec(content);
    if (fnMatch?.[1]) return `${fnMatch[1]}.tsx`;
    return index === 0 ? 'React Component' : `React Component ${index + 1}`;
  }
  if (kind === 'svg') return index === 0 ? 'SVG Graphic' : `SVG Graphic ${index + 1}`;
  if (kind === 'mermaid') return index === 0 ? 'Mermaid Diagram' : `Mermaid Diagram ${index + 1}`;
  if (kind === 'csv') return index === 0 ? 'CSV Table' : `CSV Table ${index + 1}`;
  if (kind === 'markdown') return index === 0 ? 'Document' : `Document ${index + 1}`;
  return index === 0 ? 'Code Snippet' : `Code Snippet ${index + 1}`;
}

/** 计算给定 `(conversationId, title, kind)` 的下一个版本号。 */
export function computeNextArtifactVersion(
  existing: readonly ArtifactItem[],
  conversationId: string,
  title: string,
  kind: ArtifactKind,
): number {
  const normalizedTitle = title.trim().toLowerCase();
  let maxVersion = 0;
  for (const item of existing) {
    if (
      item.conversationId === conversationId &&
      item.kind === kind &&
      item.title.trim().toLowerCase() === normalizedTitle
    ) {
      if (item.version > maxVersion) maxVersion = item.version;
    }
  }
  return maxVersion + 1;
}

export interface ExtractArtifactOptions {
  conversationId: string;
  messageId?: string | null;
  existingArtifacts?: readonly ArtifactItem[];
}

/** 从 Markdown 文本中自动抽取可渲染的 Artifacts，并递增同标题版本号。 */
export function detectArtifactsFromMarkdown(
  markdown: string,
  opts: ExtractArtifactOptions,
): ArtifactInput[] {
  if (!markdown || !markdown.includes('```')) return [];

  const extracted: ArtifactInput[] = [];
  const runningHistory: ArtifactItem[] = [...(opts.existingArtifacts ?? [])];
  FENCED_BLOCK_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  let blockIndex = 0;
  while ((match = FENCED_BLOCK_REGEX.exec(markdown)) !== null) {
    const rawHeader = match[1] ?? '';
    const body = (match[2] ?? '').trimEnd();
    const header = parseFenceHeader(rawHeader);
    const kind = inferArtifactKind(header.language, body);

    if (!isSubstantialVisualBlock(kind, body, header.explicitArtifact)) {
      continue;
    }

    const title = header.title || defaultTitleForKind(kind, blockIndex, body);
    const version = computeNextArtifactVersion(
      runningHistory,
      opts.conversationId,
      title,
      kind,
    );

    const artifact: ArtifactInput = {
      conversationId: opts.conversationId,
      messageId: opts.messageId ?? null,
      title,
      kind,
      language: header.language || kind,
      content: body,
      version,
    };

    extracted.push(artifact);
    runningHistory.push({
      id: `temp_${blockIndex}`,
      conversationId: opts.conversationId,
      messageId: opts.messageId ?? null,
      title,
      kind,
      language: artifact.language,
      content: body,
      version,
      createdAt: Date.now(),
    });
    blockIndex += 1;
  }

  return extracted;
}

/** 将 `create_artifact` 工具入参校验并归一化为 `ArtifactInput`。 */
export function buildArtifactFromToolInput(
  input: unknown,
  opts: ExtractArtifactOptions,
): ArtifactInput | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const content = typeof raw.content === 'string' ? raw.content : '';
  if (!content.trim()) return null;

  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : '';
  const language = typeof raw.language === 'string' ? raw.language.trim() : undefined;
  const kind: ArtifactKind = VALID_KINDS.has(rawKind as ArtifactKind)
    ? (rawKind as ArtifactKind)
    : inferArtifactKind(language, content);

  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : defaultTitleForKind(kind, 0, content);

  const version = computeNextArtifactVersion(
    opts.existingArtifacts ?? [],
    opts.conversationId,
    title,
    kind,
  );

  return {
    conversationId: opts.conversationId,
    messageId: opts.messageId ?? null,
    title,
    kind,
    language: language || kind,
    content,
    version,
  };
}
