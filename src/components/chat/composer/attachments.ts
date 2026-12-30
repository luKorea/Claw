import {
  inferExtensionForLanguage,
  type ClipboardFileEntry,
  type ClipboardImagePayload,
} from '@/lib/clipboard';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { uuid } from '@/lib/utils';
import { extractAttachmentText } from '@/lib/workstation';
import { useChatStore } from '@/stores/chat';
import { useWorkstationStore } from '@/stores/workstation';
import type {
  Attachment,
  AttachmentKind,
  FileTreeNode,
} from '@/types/workstation';

import { MAX_TEXT_ATTACHMENT_CHARS } from './types';

/** Recursively collects all non-directory nodes from a workspace file tree. */
export function flattenFiles(
  nodes: readonly FileTreeNode[],
  acc: FileTreeNode[] = [],
): FileTreeNode[] {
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

/** Infers a normalized {@link AttachmentKind} from file name and MIME type. */
export function inferAttachmentKind(
  fileName: string,
  mimeType: string,
): AttachmentKind {
  if (
    mimeType.startsWith('image/') ||
    /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(fileName)
  ) {
    return 'image';
  }
  if (mimeType === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    return 'pdf';
  }
  if (
    /\.(ts|tsx|js|jsx|rs|py|go|java|cpp|c|h|css|html|json|yaml|yml|toml|sh|sql)$/i.test(
      fileName,
    )
  ) {
    return 'code';
  }
  if (mimeType.startsWith('text/') || /\.(md|txt|csv|log)$/i.test(fileName)) {
    return 'text';
  }
  return 'file';
}

/** Infers an image MIME type from a local file path extension. */
export function inferImageMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  return 'image/png';
}

/** Estimates raw byte size from a base64-encoded data URL payload. */
export function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return 0;
  const payload = dataUrl.slice(commaIdx + 1);
  return Math.max(0, Math.floor((payload.length * 3) / 4));
}

/** Measures the UTF-8 byte length of a string. */
export function measureUtf8Bytes(content: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(content).length;
  }
  return content.length;
}

/** Formats a byte count into a compact human-readable label. */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Extracts a concise hostname display string from a URL. */
export function formatUrlHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl.slice(0, 40);
  }
}

/** Converts a clipboard image payload into a chat {@link Attachment}. */
export function clipboardImageToAttachment(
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

/** Converts a pasted or clipboard text/code snippet into a file-like {@link Attachment}. */
export function textSnippetToAttachment(
  content: string,
  detectedLanguage?: string,
): Attachment {
  const ext = inferExtensionForLanguage(detectedLanguage) || 'txt';
  const isCode = Boolean(detectedLanguage && detectedLanguage !== 'text');
  const truncated = content.length > MAX_TEXT_ATTACHMENT_CHARS;
  const extractedText = truncated
    ? content.slice(0, MAX_TEXT_ATTACHMENT_CHARS)
    : content;
  const mimeType =
    detectedLanguage === 'json' ? 'application/json' : 'text/plain';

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
export function removeExactSlice(source: string, slice: string): string {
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

/** Returns the final path segment of a POSIX or Windows file path. */
export function basenameOfPath(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || 'attachment';
}

/** Reads a browser {@link File} object as a base64 data URL. */
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

/** Converts a browser {@link File} into a chat {@link Attachment}. */
export async function fileToAttachment(file: File): Promise<Attachment> {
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

/** Detects a trailing `@query` token at the end of the composer input. */
export function detectAtTrigger(
  value: string,
): { query: string; startIndex: number } | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(value);
  if (!match) return null;
  const query = match[2] ?? '';
  const startIndex = match.index + (match[1]?.length ?? 0);
  return { query, startIndex };
}

/** Checks whether any global overlay dialog, command palette, or popover is currently open. */
export function hasOpenOverlayDialogOrPopover(): boolean {
  const ws = useWorkstationStore.getState();
  if (ws.commandPaletteOpen || ws.spotlightPreviewOpen) return true;
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [data-state="open"][data-slot="popover-content"], [data-state="open"][data-slot="dropdown-menu-content"], [data-state="open"][data-slot="select-content"]',
    ),
  );
}

/** Exports the active conversation's messages to a local Markdown file via save dialog. */
export async function exportConversationMarkdown(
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

/** Loads local file paths via Tauri commands into chat {@link Attachment} objects. */
export async function loadLocalPathsAsAttachments(
  paths: readonly string[],
): Promise<{ attachments: Attachment[]; failedCount: number }> {
  const attachments: Attachment[] = [];
  let failedCount = 0;

  for (const p of paths) {
    try {
      const extKind = inferAttachmentKind(p, '');
      if (extKind === 'image') {
        const dataUrl = await tauriInvoke<string>('read_image_as_data_url', {
          path: p,
        });
        const name = basenameOfPath(p);
        attachments.push({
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
        attachments.push({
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

  return { attachments, failedCount };
}

/** Loads clipboard file entries into chat {@link Attachment} objects, with optional image payload fallback. */
export async function loadClipboardFilesAsAttachments(
  files: readonly ClipboardFileEntry[],
  preloadedImage?: ClipboardImagePayload | null,
): Promise<{ attachments: Attachment[]; failedCount: number }> {
  const attachments: Attachment[] = [];
  let failedCount = 0;

  for (const file of files) {
    try {
      if (file.kind === 'image') {
        try {
          const dataUrl = await tauriInvoke<string>('read_image_as_data_url', {
            path: file.path,
          });
          attachments.push({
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
            attachments.push(
              clipboardImageToAttachment(preloadedImage, file.path),
            );
          } else {
            throw readErr;
          }
        }
      } else {
        const extracted = await extractAttachmentText(file.path);
        attachments.push({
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

  return { attachments, failedCount };
}
