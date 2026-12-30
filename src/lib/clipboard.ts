/**
 * Claw 2.0 智能剪贴板感知与粘贴解析基础库
 *
 * - Tauri 桌面端 (`isTauriRuntime()`): 调用 Rust 原生 `read_clipboard_content` 与
 *   `fetch_image_url_as_data_url` 命令，突破 WKWebView 无法读取 Finder 复制文件与 AppKit TIFF 截图的限制。
 * - 浏览器环境 (`!isTauriRuntime()`): 优雅降级至 `navigator.clipboard.read()` / `readText()` 与 `fetch`，
 *   权限拒绝或内容为空时永不抛错，统一返回标准 `ClipboardSnapshot`。
 */

import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';

export type ClipboardFileKind = 'image' | 'pdf' | 'doc' | 'code' | 'text';

export interface ClipboardImagePayload {
  dataUrl: string;
  mimeType: string;
  width?: number;
  height?: number;
  sizeBytes: number;
  sourceName: string;
}

export interface ClipboardFileEntry {
  path: string;
  name: string;
  kind: ClipboardFileKind;
  sizeBytes: number;
}

export type ClipboardSnapshotKind =
  | 'empty'
  | 'image'
  | 'files'
  | 'url'
  | 'code'
  | 'long-text'
  | 'text';

export interface ClipboardSnapshot {
  kind: ClipboardSnapshotKind;
  image: ClipboardImagePayload | null;
  files: ClipboardFileEntry[];
  text: string | null;
  urls: string[];
  isImageUrl: boolean;
  lineCount: number;
  charCount: number;
  detectedLanguage?: string;
}

export interface PasteInspection {
  images: File[];
  files: File[];
  text: string;
  snapshot: ClipboardSnapshot;
}

interface NativeClipboardContentResponse {
  image?: ClipboardImagePayload | null;
  files?: Array<{
    path: string;
    name: string;
    kind: string;
    sizeBytes: number;
  }>;
  text?: string | null;
}

const MAX_BROWSER_IMAGE_FETCH_BYTES = 15 * 1024 * 1024;
const LONG_TEXT_CHAR_THRESHOLD = 320;
const LONG_TEXT_LINE_THRESHOLD = 8;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|bmp|ico|svg)(?:$)/i;
const IMAGE_URL_PATH_EXT_RE = /\.(png|jpe?g|webp|gif|avif|bmp)(?:[!@][^/]*)?$/i;
const IMAGE_QUERY_HINT_RE =
  /(?:^|&)(?:format|fm|ext|type)=(?:png|jpe?g|webp|gif|avif|bmp)(?:&|$)|x-oss-process=image|imageView2|imageMogr2/i;
const IMAGE_HOST_PATH_HINT_RE =
  /^https?:\/\/(?:images\.unsplash\.com\/photo-|pbs\.twimg\.com\/media\/|i\.imgur\.com\/|cdn\.discordapp\.com\/attachments\/.+\.(?:png|jpe?g|webp|gif))/i;

const URL_EXTRACT_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;

const CODE_FILE_EXT_SET = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'rs',
  'go',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'sql',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'vue',
  'svelte',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'xml',
  'graphql',
  'gql',
  'prisma',
  'proto',
]);

const DOC_FILE_EXT_SET = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'pages',
  'numbers',
  'key',
]);

const VALID_CLIPBOARD_FILE_KINDS = new Set<ClipboardFileKind>([
  'image',
  'pdf',
  'doc',
  'code',
  'text',
]);

function createEmptySnapshot(): ClipboardSnapshot {
  return {
    kind: 'empty',
    image: null,
    files: [],
    text: null,
    urls: [],
    isImageUrl: false,
    lineCount: 0,
    charCount: 0,
  };
}

function normalizeClipboardFileKind(rawKind: string, fileName: string): ClipboardFileKind {
  if (VALID_CLIPBOARD_FILE_KINDS.has(rawKind as ClipboardFileKind)) {
    return rawKind as ClipboardFileKind;
  }
  return inferClipboardFileKind(fileName, '');
}

function inferClipboardFileKind(fileName: string, mimeType: string): ClipboardFileKind {
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.startsWith('image/') || IMAGE_EXT_RE.test(fileName)) {
    return 'image';
  }
  if (lowerMime === 'application/pdf' || /\.pdf$/i.test(fileName)) {
    return 'pdf';
  }
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1).toLowerCase() : '';
  if (DOC_FILE_EXT_SET.has(ext)) {
    return 'doc';
  }
  if (CODE_FILE_EXT_SET.has(ext)) {
    return 'code';
  }
  return 'text';
}

function cleanExtractedUrl(raw: string): string {
  return raw.replace(/[.,;:!?。，；：！？]+$/, '');
}

function isLikelyImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (IMAGE_URL_PATH_EXT_RE.test(parsed.pathname)) {
      return true;
    }
    const query = parsed.search.replace(/^\?/, '');
    if (query && IMAGE_QUERY_HINT_RE.test(query)) {
      return true;
    }
    if (IMAGE_HOST_PATH_HINT_RE.test(rawUrl)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function extractUrls(text: string): string[] {
  const matches = text.match(URL_EXTRACT_RE);
  if (!matches) return [];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of matches) {
    const cleaned = cleanExtractedUrl(raw);
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        urls.push(cleaned);
      }
    } catch {
      // 跳过格式不合法的 URL 片段
    }
  }
  return urls;
}

function isTextSolelyUrls(trimmed: string, urls: readonly string[]): boolean {
  if (urls.length === 0) return false;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every((token) => {
    const cleaned = cleanExtractedUrl(token);
    try {
      const parsed = new URL(cleaned);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  });
}

function detectCodeLanguage(trimmed: string, lineCount: number): string | undefined {
  // 1) 合法 JSON 对象或数组（支持单行与多行）
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object') {
        return 'json';
      }
    } catch {
      // 非 JSON，继续其他语言启发式检测
    }
  }

  // 2) SQL 语句
  if (
    /^(?:WITH\s+\w+\s+AS\s*\(|SELECT\s+[\s\S]+?\bFROM\b|INSERT\s+INTO\s+\S+|UPDATE\s+\S+\s+SET\s+|DELETE\s+FROM\s+\S+|CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|INDEX|FUNCTION)\s+|ALTER\s+TABLE\s+)/i.test(
      trimmed,
    )
  ) {
    return 'sql';
  }

  // 3) HTML 片段
  if (
    /<!DOCTYPE\s+html\b/i.test(trimmed) ||
    /<html\b[^>]*>/i.test(trimmed) ||
    /<(div|section|main|header|footer|article|nav|form|table|ul|ol|script|style|head|body)\b[^>]*>[\s\S]*<\/\1>/i.test(
      trimmed,
    )
  ) {
    return 'html';
  }

  // 4) Bash / Shell（shebang 或明显多行脚本特征）
  if (
    /^#!\/(?:usr\/bin\/env\s+)?(?:ba|z|da)?sh\b/m.test(trimmed) ||
    (lineCount >= 2 &&
      (/(?:^|\n)\s*(?:set\s+-[euo]+|export\s+[A-Z_][A-Z0-9_]*=|if\s+\[\s+.+\s+\];\s*then|for\s+\w+\s+in\s+)/.test(
        trimmed,
      ) ||
        /^(?:curl|pnpm|npm|yarn|cargo|git|docker|kubectl|brew)\s+[^\n]+\\\s*\n/m.test(trimmed)))
  ) {
    return 'bash';
  }

  // 5) Rust
  if (
    /(?:^|\n)\s*(?:pub\s+)?(?:async\s+)?fn\s+[a-z_]\w*\s*(?:<[^>]+>)?\s*\(/.test(trimmed) ||
    /(?:^|\n)\s*(?:pub\s+)?(?:struct|enum|trait)\s+[A-Z]\w*/.test(trimmed) ||
    /#\[derive\([^)]+\)\]/.test(trimmed) ||
    /(?:^|\n)\s*impl(?:<[^>]+>)?\s+[A-Z]\w*/.test(trimmed) ||
    (lineCount >= 2 &&
      /(?:^|\n)\s*use\s+[a-z_]\w*::/.test(trimmed) &&
      /\blet\s+(?:mut\s+)?\w+/.test(trimmed))
  ) {
    return 'rust';
  }

  // 6) Go
  if (
    (/(?:^|\n)\s*package\s+[a-z_]\w*\s*(?:\n|$)/.test(trimmed) &&
      /(?:^|\n)\s*(?:import\s+[("]|func\s+)/.test(trimmed)) ||
    /(?:^|\n)\s*func\s+(?:\([^)]+\)\s*)?[A-Za-z_]\w*\s*\([^)]*\)\s*(?:\([^)]+\)|[*\w[\]]+)?\s*\{/.test(
      trimmed,
    )
  ) {
    return 'go';
  }

  // 7) Python
  if (
    /(?:^|\n)\s*(?:async\s+)?def\s+[a-z_]\w*\s*\([^)]*\)\s*(?:->\s*[^:\n]+)?:\s*(?:\n|$)/.test(
      trimmed,
    ) ||
    /(?:^|\n)\s*class\s+[A-Z]\w*(?:\([^)]*\))?:\s*\n/.test(trimmed) ||
    /if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed) ||
    (lineCount >= 2 &&
      /(?:^|\n)\s*(?:from\s+[\w.]+\s+import\s+|import\s+[a-z_]\w*)/.test(trimmed) &&
      /(?:^|\n)(?:\s{2,}|\t)\S/.test(trimmed))
  ) {
    return 'python';
  }

  // 8) TSX / TypeScript
  const hasJsTsKeyword =
    /(?:^|\n)\s*(?:export\s+(?:default\s+)?)?(?:interface|type|const|let|var|function|async\s+function|class)\s+[A-Za-z_$][\w$]*/.test(
      trimmed,
    ) ||
    /(?:^|\n)\s*import\s+(?:type\s+)?(?:\{[^}]+\}|[A-Za-z_$][\w$]*|\*\s+as\s+\w+)\s+from\s+['"][^'"]+['"]/.test(
      trimmed,
    );

  const hasTsTypeAnnotations =
    /(?:^|\n)\s*(?:export\s+)?(?:interface|type)\s+[A-Z]\w*/.test(trimmed) ||
    /:\s*(?:string|number|boolean|unknown|never|void|Promise<|Record<|Array<|readonly\s+)/.test(
      trimmed,
    );

  const hasJsxTag =
    /<[A-Z][A-Za-z0-9]*[\s/>]/.test(trimmed) ||
    /return\s*\(\s*<[a-zA-Z][\w-]*/.test(trimmed);

  if (hasJsTsKeyword && hasJsxTag) {
    return 'tsx';
  }
  if (hasTsTypeAnnotations && (hasJsTsKeyword || lineCount >= 2)) {
    return 'ts';
  }
  if (
    hasJsTsKeyword &&
    (lineCount >= 2 || /=>\s*\{|\);\s*$|\{\s*return\b/.test(trimmed))
  ) {
    return 'ts';
  }

  // 9) CSS
  if (
    lineCount >= 2 &&
    /(?:^|\n)\s*(?:@media\b|:root\b|[.#][a-zA-Z_-][\w-]*|[a-z]+\s*,\s*[a-z]+)[^{]*\{\s*\n?\s*[a-z-]+\s*:\s*[^;{}]+;/m.test(
      trimmed,
    )
  ) {
    return 'css';
  }

  return undefined;
}

/**
 * 分类纯文本剪贴板内容：识别单/多 URL、图片 URL、常见编程语言代码与长文本。
 */
export function classifyClipboardText(
  rawText: string | null | undefined,
): Pick<
  ClipboardSnapshot,
  'kind' | 'text' | 'urls' | 'isImageUrl' | 'lineCount' | 'charCount' | 'detectedLanguage'
> {
  if (rawText == null || rawText.trim().length === 0) {
    return {
      kind: 'empty',
      text: null,
      urls: [],
      isImageUrl: false,
      lineCount: 0,
      charCount: 0,
    };
  }

  const trimmed = rawText.trim();
  const charCount = rawText.length;
  const lineCount = rawText.split(/\r\n|\r|\n/).length;
  const urls = extractUrls(rawText);

  if (isTextSolelyUrls(trimmed, urls)) {
    const isImageUrl = urls.length > 0 && urls.every((u) => isLikelyImageUrl(u));
    return {
      kind: 'url',
      text: rawText,
      urls,
      isImageUrl,
      lineCount,
      charCount,
    };
  }

  const detectedLanguage = detectCodeLanguage(trimmed, lineCount);
  if (detectedLanguage) {
    return {
      kind: 'code',
      text: rawText,
      urls,
      isImageUrl: false,
      lineCount,
      charCount,
      detectedLanguage,
    };
  }

  if (charCount >= LONG_TEXT_CHAR_THRESHOLD || lineCount >= LONG_TEXT_LINE_THRESHOLD) {
    return {
      kind: 'long-text',
      text: rawText,
      urls,
      isImageUrl: false,
      lineCount,
      charCount,
    };
  }

  return {
    kind: 'text',
    text: rawText,
    urls,
    isImageUrl: false,
    lineCount,
    charCount,
  };
}

function buildSnapshotFromNative(native: NativeClipboardContentResponse): ClipboardSnapshot {
  const files: ClipboardFileEntry[] = (native.files ?? []).map((entry) => ({
    path: entry.path,
    name: entry.name,
    kind: normalizeClipboardFileKind(entry.kind, entry.name),
    sizeBytes: entry.sizeBytes,
  }));

  const image: ClipboardImagePayload | null = native.image
    ? {
        dataUrl: native.image.dataUrl,
        mimeType: native.image.mimeType,
        ...(native.image.width !== undefined && native.image.width !== null
          ? { width: native.image.width }
          : {}),
        ...(native.image.height !== undefined && native.image.height !== null
          ? { height: native.image.height }
          : {}),
        sizeBytes: native.image.sizeBytes,
        sourceName: native.image.sourceName,
      }
    : null;

  const textClassified = classifyClipboardText(native.text);

  const hasNonImageOrMultiFiles =
    files.length > 1 || files.some((file) => file.kind !== 'image');

  let kind: ClipboardSnapshotKind;
  if (hasNonImageOrMultiFiles) {
    kind = 'files';
  } else if (image) {
    kind = 'image';
  } else if (files.length > 0) {
    kind = 'files';
  } else {
    kind = textClassified.kind;
  }

  return {
    kind,
    image,
    files,
    text: textClassified.text,
    urls: textClassified.urls,
    isImageUrl: textClassified.isImageUrl,
    lineCount: textClassified.lineCount,
    charCount: textClassified.charCount,
    ...(textClassified.detectedLanguage
      ? { detectedLanguage: textClassified.detectedLanguage }
      : {}),
  };
}

function extFromImageMime(mimeType: string): string {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  switch (normalized) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/avif':
      return 'avif';
    case 'image/bmp':
      return 'bmp';
    case 'image/svg+xml':
      return 'svg';
    case 'image/png':
    default:
      return 'png';
  }
}

function detectMagicImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取二进制内容失败'));
    reader.readAsDataURL(blob);
  });
}

function blobToText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') {
    return blob.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('读取文本内容失败'));
    reader.readAsText(blob);
  });
}

function deriveSourceNameFromUrl(url: string, mimeType: string): string {
  const fallbackExt = extFromImageMime(mimeType);
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const rawLast = segments[segments.length - 1] ?? '';
    const decoded = Array.from(decodeURIComponent(rawLast), (ch) =>
      ch.charCodeAt(0) < 32 ? '-' : ch,
    )
      .join('')
      .replace(/[<>:"/\\|?*]/g, '-')
      .replace(/^\.+/, '')
      .trim();
    if (!decoded) {
      return `remote-image.${fallbackExt}`;
    }
    if (/\.[a-zA-Z0-9]{2,5}$/.test(decoded)) {
      return decoded;
    }
    return `${decoded}.${fallbackExt}`;
  } catch {
    return `remote-image.${fallbackExt}`;
  }
}

async function readBrowserClipboard(): Promise<ClipboardSnapshot> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return createEmptySnapshot();
  }

  let image: ClipboardImagePayload | null = null;
  let text: string | null = null;

  if (typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (!image) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            if (blob.size > 0 && blob.size <= 20 * 1024 * 1024) {
              const dataUrl = await blobToDataUrl(blob);
              const mimeType = blob.type || imageType;
              image = {
                dataUrl,
                mimeType,
                sizeBytes: blob.size,
                sourceName: `clipboard-image.${extFromImageMime(mimeType)}`,
              };
            }
          }
        }
        if (text === null && item.types.includes('text/plain')) {
          const textBlob = await item.getType('text/plain');
          const raw = await blobToText(textBlob);
          if (raw.trim().length > 0) {
            text = raw;
          }
        }
      }
    } catch {
      // 权限拒绝或浏览器未授予剪贴板富媒体权限时静默降级至 readText
    }
  }

  if (text === null && typeof navigator.clipboard.readText === 'function') {
    try {
      const raw = await navigator.clipboard.readText();
      if (raw.trim().length > 0) {
        text = raw;
      }
    } catch {
      // 权限拒绝时静默降级返回空快照
    }
  }

  const textClassified = classifyClipboardText(text);
  const kind: ClipboardSnapshotKind = image ? 'image' : textClassified.kind;

  return {
    kind,
    image,
    files: [],
    text: textClassified.text,
    urls: textClassified.urls,
    isImageUrl: textClassified.isImageUrl,
    lineCount: textClassified.lineCount,
    charCount: textClassified.charCount,
    ...(textClassified.detectedLanguage
      ? { detectedLanguage: textClassified.detectedLanguage }
      : {}),
  };
}

/**
 * 读取系统或浏览器剪贴板并生成结构化的智能感知快照。
 *
 * - Tauri 桌面端调用 Rust `read_clipboard_content`，支持 Finder 文件、原生截图与纯文本；
 * - 浏览器端优先调用 `navigator.clipboard.read()`，失败时降级 `readText()`，权限拒绝永不抛错。
 */
export async function readSmartClipboard(): Promise<ClipboardSnapshot> {
  if (isTauriRuntime()) {
    try {
      const native = await tauriInvoke<NativeClipboardContentResponse>(
        'read_clipboard_content',
      );
      return buildSnapshotFromNative(native ?? {});
    } catch {
      return createEmptySnapshot();
    }
  }
  return readBrowserClipboard();
}

/**
 * 拉取远程图片 URL 并转换为内联 Base64 Data URL 载荷。
 *
 * - Tauri 桌面端走 Rust `fetch_image_url_as_data_url`（含完整 SSRF 防护与 15MB 限流）；
 * - 浏览器端使用 `fetch` + `FileReader` 转换。
 */
export async function fetchImageUrlAsDataUrl(url: string): Promise<ClipboardImagePayload> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('图片链接必须以 http:// 或 https:// 开头');
  }

  if (isTauriRuntime()) {
    return tauriInvoke<ClipboardImagePayload>('fetch_image_url_as_data_url', {
      url: trimmed,
    });
  }

  const resp = await fetch(trimmed);
  if (!resp.ok) {
    throw new Error(`拉取图片失败：HTTP ${resp.status}`);
  }
  const blob = await resp.blob();
  if (blob.size === 0) {
    throw new Error('远程图片内容为空');
  }
  if (blob.size > MAX_BROWSER_IMAGE_FETCH_BYTES) {
    throw new Error('远程图片超过 15MB 大小限制');
  }

  const headerMime = (blob.type || resp.headers.get('content-type') || '')
    .split(';')[0]
    ?.trim()
    .toLowerCase();
  let magicMime: string | null = null;
  if (typeof blob.arrayBuffer === 'function') {
    const headBytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    magicMime = detectMagicImageMime(headBytes);
  }
  const resolvedMime =
    magicMime || (headerMime && headerMime.startsWith('image/') ? headerMime : '');
  if (!resolvedMime) {
    throw new Error('目标链接返回的不是有效图片资源');
  }

  const typedBlob = blob.type === resolvedMime ? blob : blob.slice(0, blob.size, resolvedMime);
  const dataUrl = await blobToDataUrl(typedBlob);
  return {
    dataUrl,
    mimeType: resolvedMime,
    sizeBytes: blob.size,
    sourceName: deriveSourceNameFromUrl(trimmed, resolvedMime),
  };
}

/**
 * 解析 DOM `paste` 事件中的图片、文件与纯文本，并同步生成对应的 `ClipboardSnapshot`。
 */
export function inspectPasteEvent(
  e: Pick<ClipboardEvent, 'clipboardData'>,
): PasteInspection {
  const dt = e.clipboardData;
  if (!dt) {
    return {
      images: [],
      files: [],
      text: '',
      snapshot: createEmptySnapshot(),
    };
  }

  const extractedFiles: File[] = [];
  const seenKeys = new Set<string>();
  const pushUniqueFile = (file: File | null) => {
    if (!file) return;
    const key = `${file.name}::${file.size}::${file.type}::${file.lastModified}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    extractedFiles.push(file);
  };

  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i];
      if (item && item.kind === 'file') {
        pushUniqueFile(item.getAsFile());
      }
    }
  }
  if (extractedFiles.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      pushUniqueFile(dt.files[i] ?? null);
    }
  }

  const images: File[] = [];
  const files: File[] = [];
  for (const file of extractedFiles) {
    if (file.type.startsWith('image/') || IMAGE_EXT_RE.test(file.name)) {
      images.push(file);
    } else {
      files.push(file);
    }
  }

  const text = typeof dt.getData === 'function' ? dt.getData('text/plain') || '' : '';
  const textClassified = classifyClipboardText(text);

  const fileEntries: ClipboardFileEntry[] = [...files, ...images].map((file) => ({
    path: '',
    name: file.name || 'clipboard-file',
    kind: inferClipboardFileKind(file.name, file.type),
    sizeBytes: file.size,
  }));

  let kind: ClipboardSnapshotKind;
  if (files.length > 0 || images.length > 1) {
    kind = 'files';
  } else if (images.length === 1) {
    kind = 'image';
  } else {
    kind = textClassified.kind;
  }

  const snapshot: ClipboardSnapshot = {
    kind,
    image: null,
    files: fileEntries,
    text: textClassified.text,
    urls: textClassified.urls,
    isImageUrl: textClassified.isImageUrl,
    lineCount: textClassified.lineCount,
    charCount: textClassified.charCount,
    ...(textClassified.detectedLanguage
      ? { detectedLanguage: textClassified.detectedLanguage }
      : {}),
  };

  return {
    images,
    files,
    text,
    snapshot,
  };
}

/**
 * 从生图/生视频提示词中检测显式画幅比例（如 `16:9`、`9：16`），并校验其属于当前模型允许的比例集合。
 */
export function detectPromptAspectRatio(
  prompt: string,
  allowedRatios: readonly string[],
): string | null {
  if (!prompt.trim() || allowedRatios.length === 0) {
    return null;
  }
  const allowedSet = new Set(allowedRatios.map((r) => r.trim()));
  const ratioRe = /(?:^|[^\d])(\d{1,2})\s*[:：]\s*(\d{1,2})(?=[^\d]|$)/g;
  let match: RegExpExecArray | null = ratioRe.exec(prompt);
  while (match !== null) {
    const candidate = `${match[1]}:${match[2]}`;
    if (allowedSet.has(candidate)) {
      return candidate;
    }
    match = ratioRe.exec(prompt);
  }
  return null;
}

/**
 * 将检测到的编程语言标识映射为默认文件扩展名（供长文本/代码折叠为附件卡片使用）。
 */
export function inferExtensionForLanguage(lang?: string): string {
  const normalized = lang?.trim().toLowerCase();
  switch (normalized) {
    case 'ts':
    case 'typescript':
      return 'ts';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'javascript':
      return 'js';
    case 'jsx':
      return 'jsx';
    case 'json':
      return 'json';
    case 'python':
    case 'py':
      return 'py';
    case 'sql':
      return 'sql';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'bash':
    case 'sh':
    case 'shell':
    case 'zsh':
      return 'sh';
    case 'rust':
    case 'rs':
      return 'rs';
    case 'go':
    case 'golang':
      return 'go';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'markdown':
    case 'md':
      return 'md';
    case 'xml':
      return 'xml';
    case 'java':
      return 'java';
    case 'cpp':
    case 'c++':
      return 'cpp';
    case 'c':
      return 'c';
    default:
      return 'txt';
  }
}
