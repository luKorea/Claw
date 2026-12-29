/**
 * Right Split Workbench Canvas 纯工具函数
 *
 * 独立存放非组件逻辑，保持 React Fast Refresh 边界纯净与单测友好。
 */

import type { ArtifactItem, ArtifactKind, FileTreeNode } from '@/types/workstation';

// ── Artifact Helpers ────────────────────────────────────────────────────────

export interface ArtifactGroup {
  key: string;
  title: string;
  kind: ArtifactKind;
  versions: ArtifactItem[];
  latest: ArtifactItem;
}

/** 按 `(kind, title)` 对话内 Artifact 分组，每组内部按 version 升序排列。 */
export function groupArtifactsByTitle(items: readonly ArtifactItem[]): ArtifactGroup[] {
  const map = new Map<string, ArtifactItem[]>();
  for (const item of items) {
    const key = `${item.kind}::${item.title.trim().toLowerCase()}`;
    const bucket = map.get(key) ?? [];
    bucket.push(item);
    map.set(key, bucket);
  }

  const groups: ArtifactGroup[] = [];
  for (const [key, list] of map.entries()) {
    const sorted = [...list].sort((a, b) => {
      if (a.version !== b.version) return a.version - b.version;
      return a.createdAt - b.createdAt;
    });
    const latest = sorted[sorted.length - 1]!;
    groups.push({
      key,
      title: latest.title,
      kind: latest.kind,
      versions: sorted,
      latest,
    });
  }

  return groups.sort((a, b) => b.latest.createdAt - a.latest.createdAt);
}

/** 推断 Artifact 下载文件扩展名。 */
export function getArtifactFileExtension(kind: ArtifactKind, language?: string | null): string {
  switch (kind) {
    case 'html':
      return '.html';
    case 'svg':
      return '.svg';
    case 'react':
      return '.tsx';
    case 'mermaid':
      return '.mmd';
    case 'markdown':
      return '.md';
    case 'csv':
      return '.csv';
    case 'code': {
      const lang = (language ?? '').trim().toLowerCase();
      if (lang === 'ts' || lang === 'typescript') return '.ts';
      if (lang === 'tsx') return '.tsx';
      if (lang === 'js' || lang === 'javascript') return '.js';
      if (lang === 'jsx') return '.jsx';
      if (lang === 'py' || lang === 'python') return '.py';
      if (lang === 'rs' || lang === 'rust') return '.rs';
      if (lang === 'json') return '.json';
      if (lang === 'css') return '.css';
      if (lang === 'sql') return '.sql';
      if (lang === 'sh' || lang === 'bash' || lang === 'zsh') return '.sh';
      return '.txt';
    }
  }
}

/** 为下载文件构造安全文件名。 */
export function buildArtifactFilename(item: Pick<ArtifactItem, 'title' | 'kind' | 'language' | 'version'>): string {
  const ext = getArtifactFileExtension(item.kind, item.language);
  const raw = item.title
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const base = raw || `artifact-${item.kind}`;
  const withoutExt = base.toLowerCase().endsWith(ext) ? base.slice(0, -ext.length) : base;
  const versionSuffix = item.version > 1 ? `-v${item.version}` : '';
  return `${withoutExt}${versionSuffix}${ext}`;
}

/** 人类可读的 Artifact 类型标签。 */
export function getArtifactKindLabel(kind: ArtifactKind): string {
  switch (kind) {
    case 'html':
      return 'HTML';
    case 'react':
      return 'React';
    case 'svg':
      return 'SVG';
    case 'mermaid':
      return 'Mermaid';
    case 'markdown':
      return 'Markdown';
    case 'csv':
      return 'CSV';
    case 'code':
      return 'Code';
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 构造 HTML Artifact 沙箱文档（兼容完整文档与局部 HTML 片段）。 */
export function buildHtmlSandboxDoc(content: string, isDark: boolean): string {
  const trimmed = content.trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }

  const bg = isDark ? '#181818' : '#ffffff';
  const fg = isDark ? '#f5f5f5' : '#181818';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 16px;
      background: ${bg};
      color: ${fg};
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      line-height: 1.5;
    }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

/** 构造 SVG Artifact 沙箱文档（移除潜在 script 标签并居中适配视口）。 */
export function buildSvgSandboxDoc(content: string, isDark: boolean): string {
  const sanitized = content.replace(/<script[\s\S]*?<\/script>/gi, '').trim();
  const bg = isDark ? '#141414' : '#f5f5f5';
  const grid = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      min-height: 240px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      box-sizing: border-box;
      background-color: ${bg};
      background-image:
        linear-gradient(45deg, ${grid} 25%, transparent 25%),
        linear-gradient(-45deg, ${grid} 25%, transparent 25%),
        linear-gradient(45deg, transparent 75%, ${grid} 75%),
        linear-gradient(-45deg, transparent 75%, ${grid} 75%);
      background-size: 16px 16px;
      background-position: 0 0, 0 8px, 8px -8px, -8px 0;
    }
    svg {
      max-width: 100%;
      max-height: 100%;
      height: auto;
    }
  </style>
</head>
<body>
${sanitized}
</body>
</html>`;
}

/** 从 React TSX/JSX 代码中提取最外层 return(...) JSX 片段用于离线静态沙箱渲染。 */
function extractStaticJsxMarkup(code: string): string | null {
  const returnIdx = code.lastIndexOf('return');
  if (returnIdx === -1) return null;
  const afterReturn = code.slice(returnIdx + 'return'.length).trim();

  let raw = '';
  if (afterReturn.startsWith('(')) {
    let depth = 0;
    for (let i = 0; i < afterReturn.length; i += 1) {
      const ch = afterReturn[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          raw = afterReturn.slice(1, i).trim();
          break;
        }
      }
    }
  } else if (afterReturn.startsWith('<')) {
    const endSemi = afterReturn.indexOf(';');
    raw = (endSemi === -1 ? afterReturn : afterReturn.slice(0, endSemi)).trim();
  }

  if (!raw || !raw.startsWith('<')) return null;

  // 将常见 JSX 语法轻量化转为安全 HTML 静态预览
  return raw
    .replace(/\bclassName=/g, 'class=')
    .replace(/\bhtmlFor=/g, 'for=')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\son[A-Z]\w*=\{[^}]*\}/g, '')
    .replace(/<>|<\/>/g, '')
    .replace(/\{([^{}]+)\}/g, (_match, expr: string) => {
      const trimmed = expr.trim();
      if (
        (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith('`') && trimmed.endsWith('`'))
      ) {
        return escapeHtml(trimmed.slice(1, -1));
      }
      return `<span class="claw-expr">${escapeHtml(trimmed)}</span>`;
    });
}

/** 构造 React Artifact 离线沙箱预览文档（无需外部 CDN，严格隔离）。 */
export function buildReactSandboxDoc(content: string, title: string, isDark: boolean): string {
  const bg = isDark ? '#181818' : '#ffffff';
  const fg = isDark ? '#f5f5f5' : '#181818';
  const muted = isDark ? '#999999' : '#666666';
  const border = isDark ? 'rgba(255,255,255,0.12)' : '#e5e5e5';
  const surface = isDark ? '#242424' : '#f5f5f5';
  const accent = isDark ? '#34d399' : '#00b96b';
  const accentBg = isDark ? 'rgba(52, 211, 153, 0.14)' : 'rgba(0, 185, 107, 0.12)';

  const extracted = extractStaticJsxMarkup(content);
  const componentMatch = /(?:export\s+default\s+function|function|const)\s+([A-Z]\w*)/.exec(content);
  const componentName = componentMatch?.[1] ?? title;

  const bodyHtml = extracted
    ? `<div class="claw-react-stage">${extracted}</div>`
    : `<div class="claw-react-fallback">
        <div class="claw-badge">React Component Preview</div>
        <h3>${escapeHtml(componentName)}</h3>
        <p>该组件包含动态运行时逻辑，已在安全沙箱中展示结构摘要；可切换至 <strong>Code</strong> 视图查看完整源码。</p>
      </div>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 16px;
      background: ${bg};
      color: ${fg};
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 14px;
      line-height: 1.5;
    }
    .claw-react-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 10px;
      margin-bottom: 12px;
      border-radius: 8px;
      border: 1px solid ${border};
      background: ${surface};
      font-size: 11px;
      color: ${muted};
    }
    .claw-react-banner strong { color: ${accent}; font-weight: 600; }
    .claw-expr {
      display: inline-block;
      padding: 0 5px;
      border-radius: 4px;
      background: ${accentBg};
      color: ${accent};
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 0.85em;
    }
    .claw-react-fallback {
      border: 1px dashed ${border};
      border-radius: 10px;
      padding: 20px;
      background: ${surface};
    }
    .claw-badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 600;
      color: ${accent};
      background: ${accentBg};
      padding: 2px 8px;
      border-radius: 999px;
      margin-bottom: 8px;
    }
    button {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid ${border};
      background: ${surface};
      color: ${fg};
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="claw-react-banner">
    <span>组件：<strong>${escapeHtml(componentName)}</strong></span>
    <span>Sandboxed Static Preview</span>
  </div>
  ${bodyHtml}
  <script>
    // 禁止外链导航与表单真实提交，保持沙箱纯净
    document.addEventListener('submit', function(e) { e.preventDefault(); });
  </script>
</body>
</html>`;
}

// ── CSV Parser ──────────────────────────────────────────────────────────────

export interface ParsedCsvTable {
  headers: string[];
  rows: string[][];
}

/** RFC-4180 兼容 CSV 解析器，支持引号包裹与内部逗号/双引号转义。 */
export function parseCsvTable(raw: string): ParsedCsvTable {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return { headers: [], rows: [] };

  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      records.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      records.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    records.push(row);
  }

  const nonEmpty = records.filter((r) => r.some((c) => c.length > 0));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0]!;
  const colCount = Math.max(headers.length, ...nonEmpty.map((r) => r.length));
  const normalizedHeaders = Array.from(
    { length: colCount },
    (_, idx) => headers[idx] || `Col ${idx + 1}`,
  );
  const rows = nonEmpty.slice(1).map((r) =>
    Array.from({ length: colCount }, (_, idx) => r[idx] ?? ''),
  );

  return { headers: normalizedHeaders, rows };
}

// ── Unified Diff Parser ─────────────────────────────────────────────────────

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context';

export interface ParsedDiffLine {
  kind: DiffLineKind;
  marker: string;
  text: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface ParsedUnifiedDiff {
  lines: ParsedDiffLine[];
  additions: number;
  deletions: number;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

/** 将 Unified Diff 文本解析为带行号与类型标记的结构化行数组。 */
export function parseUnifiedDiff(diffText: string): ParsedUnifiedDiff {
  if (!diffText.trim()) {
    return { lines: [], additions: 0, deletions: 0 };
  }

  const rawLines = diffText.replace(/\r\n/g, '\n').split('\n');
  const lines: ParsedDiffLine[] = [];
  let oldLine: number | null = null;
  let newLine: number | null = null;
  let additions = 0;
  let deletions = 0;

  for (const raw of rawLines) {
    if (
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('\\ No newline')
    ) {
      lines.push({
        kind: 'meta',
        marker: '',
        text: raw,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1]!, 10);
      newLine = Number.parseInt(hunkMatch[2]!, 10);
      lines.push({
        kind: 'hunk',
        marker: '@@',
        text: raw,
        oldLineNumber: null,
        newLineNumber: null,
      });
      continue;
    }

    if (raw.startsWith('+')) {
      additions += 1;
      lines.push({
        kind: 'add',
        marker: '+',
        text: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      });
      if (newLine !== null) newLine += 1;
      continue;
    }

    if (raw.startsWith('-')) {
      deletions += 1;
      lines.push({
        kind: 'del',
        marker: '-',
        text: raw.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      });
      if (oldLine !== null) oldLine += 1;
      continue;
    }

    lines.push({
      kind: 'context',
      marker: ' ',
      text: raw.startsWith(' ') ? raw.slice(1) : raw,
      oldLineNumber: oldLine,
      newLineNumber: newLine,
    });
    if (oldLine !== null) oldLine += 1;
    if (newLine !== null) newLine += 1;
  }

  return { lines, additions, deletions };
}

// ── File Tree & Formatting Helpers ──────────────────────────────────────────

/** 过滤文件树：保留路径或文件名匹配的节点及其祖先目录。 */
export function filterFileTree(
  nodes: readonly FileTreeNode[],
  query: string,
): FileTreeNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...nodes];

  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    const selfMatches =
      node.name.toLowerCase().includes(needle) ||
      node.relativePath.toLowerCase().includes(needle);

    if (node.isDir) {
      const filteredChildren = filterFileTree(node.children ?? [], needle);
      if (selfMatches || filteredChildren.length > 0) {
        out.push({
          ...node,
          children: selfMatches ? node.children : filteredChildren,
        });
      }
    } else if (selfMatches) {
      out.push(node);
    }
  }
  return out;
}

/** 统计文件树中非目录文件数量。 */
export function countTreeFiles(nodes: readonly FileTreeNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.isDir) {
      count += countTreeFiles(node.children ?? []);
    } else {
      count += 1;
    }
  }
  return count;
}

/** 将字节数格式化为紧凑可读文本。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 将毫秒耗时格式化为终端/对比栏可读格式。 */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/** 提取路径 basename 与父目录部分。 */
export function splitFilePath(fullPath: string): { fileName: string; dirPath: string } {
  const normalized = fullPath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  if (idx === -1) return { fileName: normalized, dirPath: '' };
  return {
    fileName: normalized.slice(idx + 1),
    dirPath: normalized.slice(0, idx),
  };
}

/** 格式化相对时间（简明中文）。 */
export function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

/** 净化 Mermaid 生成的 SVG DOM 节点（使用 HTML5 SVG 命名空间解析，移除潜在脚本与事件处理器）。 */
export function sanitizeSvgElement(svgMarkup: string): SVGElement | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(svgMarkup, 'text/html');
  const svg = doc.querySelector('svg');
  if (!svg) return null;

  svg.querySelectorAll('script, iframe, object, embed').forEach((node) => node.remove());
  const allElements = [svg, ...Array.from(svg.querySelectorAll('*'))];
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || val.startsWith('javascript:')) {
        el.removeAttribute(attr.name);
      } else if (
        (name === 'href' || name === 'xlink:href') &&
        (val.startsWith('vbscript:') || val.startsWith('data:text/html'))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }
  return svg;
}

/** 净化 Mermaid 输出 SVG，并拦截 Mermaid 内置错误占位图。 */
export function sanitizeMermaidSvg(svgMarkup: string): SVGElement | null {
  const cleanSvg = sanitizeSvgElement(svgMarkup);
  if (!cleanSvg) return null;

  if (
    cleanSvg.getAttribute('aria-roledescription') === 'error' ||
    cleanSvg.querySelector('.error-icon')
  ) {
    return null;
  }

  return cleanSvg;
}

export const LIGHT_MERMAID_THEME_VARS = {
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

export const DARK_MERMAID_THEME_VARS = {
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

/**
 * 全局 Mermaid 串行渲染队列：
 * Mermaid 的全局单例 `initialize` + `render` 在并发流式渲染或多图同时挂载时会互相覆盖配置与临时 DOM，
 * 通过单一 Promise 链串行化所有调用并隔离单次异常，避免互相污染。
 */
let mermaidSerialTail: Promise<unknown> = Promise.resolve();

export function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidSerialTail.then(task, task);
  mermaidSerialTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/** 根据文件名推断 Shiki 高亮语言标识。 */
export function inferCodeLanguageFromFilename(filename: string): string {
  const lower = filename.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'jsx';
    case 'rs':
      return 'rust';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'java':
      return 'java';
    case 'kt':
      return 'kotlin';
    case 'swift':
      return 'swift';
    case 'c':
    case 'h':
      return 'c';
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
      return 'cpp';
    case 'css':
      return 'css';
    case 'scss':
      return 'scss';
    case 'html':
    case 'htm':
      return 'html';
    case 'xml':
    case 'svg':
      return 'xml';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'toml':
      return 'toml';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'bash';
    case 'sql':
      return 'sql';
    case 'dockerfile':
      return 'dockerfile';
    default:
      if (lower === 'dockerfile') return 'dockerfile';
      if (lower === 'makefile') return 'makefile';
      return 'text';
  }
}

const SAFE_STYLE_PROP_RE = /^(color|font-style|font-weight|text-decoration|--shiki-[a-z-]+)$/i;

function sanitizeInlineStyle(rawStyle: string): string {
  const safeDecls: string[] = [];
  for (const part of rawStyle.split(';')) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = part.slice(0, colonIdx).trim();
    const val = part.slice(colonIdx + 1).trim();
    if (!SAFE_STYLE_PROP_RE.test(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:/i.test(val)) continue;
    safeDecls.push(`${prop}:${val}`);
  }
  return safeDecls.join(';');
}

function cloneSafeShikiNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === 'br') {
    return targetDoc.createElement('br');
  }
  if (tag !== 'span') {
    const frag = targetDoc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cloned = cloneSafeShikiNode(child, targetDoc);
      if (cloned) frag.appendChild(cloned);
    }
    return frag;
  }
  const span = targetDoc.createElement('span');
  const styleAttr = el.getAttribute('style');
  if (styleAttr) {
    const cleanStyle = sanitizeInlineStyle(styleAttr);
    if (cleanStyle) span.setAttribute('style', cleanStyle);
  }
  for (const child of Array.from(el.childNodes)) {
    const cloned = cloneSafeShikiNode(child, targetDoc);
    if (cloned) span.appendChild(cloned);
  }
  return span;
}

/**
 * 将 Shiki 生成的 HTML 经由 DOMParser 白名单净化为按行组织的 DOM 片段数组，
 * 避免使用 `dangerouslySetInnerHTML`，并支持代码区与带行号预览区复用。
 */
export function buildSafeShikiLineFragments(
  shikiHtml: string,
  targetDoc: Document = document,
): DocumentFragment[] | null {
  if (typeof DOMParser === 'undefined' || !shikiHtml) return null;
  const parsed = new DOMParser().parseFromString(shikiHtml, 'text/html');
  const codeEl = parsed.querySelector('pre code') ?? parsed.querySelector('code');
  if (!codeEl) return null;

  const lineSpans = Array.from(codeEl.querySelectorAll(':scope > span.line'));
  if (lineSpans.length > 0) {
    return lineSpans.map((lineSpan) => {
      const frag = targetDoc.createDocumentFragment();
      for (const child of Array.from(lineSpan.childNodes)) {
        const cloned = cloneSafeShikiNode(child, targetDoc);
        if (cloned) frag.appendChild(cloned);
      }
      return frag;
    });
  }

  const single = targetDoc.createDocumentFragment();
  for (const child of Array.from(codeEl.childNodes)) {
    const cloned = cloneSafeShikiNode(child, targetDoc);
    if (cloned) single.appendChild(cloned);
  }
  return [single];
}
