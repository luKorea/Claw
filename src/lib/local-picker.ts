/**
 * 跨端本地目录与文件原生选择器（Tauri 桌面端 + 浏览器 File System Access / webkitdirectory）
 *
 * - Tauri 桌面端：优先调用 `@tauri-apps/plugin-dialog`，失败时降级调用 Rust `pick_directory`。
 * - 现代 Chromium / Edge 浏览器：调用 `window.showDirectoryPicker()` 直接拉起系统原生目录选择器，
 *   并扫描浅层文本文件（含 AGENTS.md / CLAUDE.md / package.json 等）供浏览器工作区实时浏览与检索。
 * - Safari / Firefox 等浏览器：回退到隐藏 `<input type="file" webkitdirectory />` 拉起系统目录选择。
 */

import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';

export interface PickedLocalFile {
  relativePath: string;
  name: string;
  content: string;
  size: number;
}

export interface PickedLocalDirectory {
  name: string;
  rootPath: string;
  files: PickedLocalFile[];
  source: 'tauri' | 'fs-access' | 'webkitdirectory';
}

export interface PickedLocalFilesResult {
  paths: string[];
  files: PickedLocalFile[];
  source: 'tauri' | 'file-input';
}

interface FsEntryHandle {
  kind: 'file' | 'directory';
  name: string;
}

interface FsFileHandle extends FsEntryHandle {
  kind: 'file';
  getFile: () => Promise<File>;
}

interface FsDirectoryHandle extends FsEntryHandle {
  kind: 'directory';
  values: () => AsyncIterable<FsFileHandle | FsDirectoryHandle>;
}

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<FsDirectoryHandle>;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  'coverage',
]);

const TEXT_FILE_EXT_RE =
  /\.(md|markdown|txt|json|jsonc|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|swift|c|cc|cpp|h|hpp|css|scss|less|html|xml|svg|yaml|yml|toml|ini|env\.example|sql|sh|zsh|bash|csv|gitignore|cursorrules)$/i;

const PRIORITY_NAMES = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  '.cursorrules',
  'README.md',
  'package.json',
  'Cargo.toml',
  'pyproject.toml',
  'go.mod',
]);

const MAX_SCAN_FILES = 80;
const MAX_SCAN_DEPTH = 2;
const MAX_FILE_BYTES = 64 * 1024;

function basenameOfPath(rawPath: string): string {
  const normalized = rawPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized || 'workspace';
}

function isReadableTextFile(name: string, size: number): boolean {
  if (size > MAX_FILE_BYTES) return false;
  return PRIORITY_NAMES.has(name) || TEXT_FILE_EXT_RE.test(name);
}

async function scanDirectoryHandle(
  handle: FsDirectoryHandle,
  prefix = '',
  depth = 0,
  acc: PickedLocalFile[] = [],
): Promise<PickedLocalFile[]> {
  if (depth > MAX_SCAN_DEPTH || acc.length >= MAX_SCAN_FILES) return acc;

  try {
    for await (const entry of handle.values()) {
      if (acc.length >= MAX_SCAN_FILES) break;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (IGNORED_DIRS.has(entry.name) || (entry.name.startsWith('.') && entry.name !== '.claw')) {
          continue;
        }
        await scanDirectoryHandle(entry, rel, depth + 1, acc);
      } else {
        try {
          const file = await entry.getFile();
          if (!isReadableTextFile(entry.name, file.size)) continue;
          const content = await file.text();
          acc.push({
            relativePath: rel,
            name: entry.name,
            content,
            size: file.size,
          });
        } catch {
          // 跳过不可读或权限受限文件
        }
      }
    }
  } catch {
    // 忽略单个子目录枚举失败
  }

  return acc;
}

function pickDirectoryViaWebkitInput(): Promise<PickedLocalDirectory | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';

    let settled = false;
    const finish = (result: PickedLocalDirectory | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', handleWindowFocus);
      input.remove();
      resolve(result);
    };

    const handleWindowFocus = () => {
      // 用户取消原生文件对话框后，浏览器不触发 change，短暂延迟后安全收尾
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 400);
    };

    input.addEventListener('cancel', () => finish(null), { once: true });
    input.addEventListener(
      'change',
      async () => {
        const list = input.files ? Array.from(input.files) : [];
        if (list.length === 0) {
          finish(null);
          return;
        }
        const firstRel = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        const rootName = firstRel.split('/')[0]?.trim() || 'local-workspace';
        const files: PickedLocalFile[] = [];

        for (const file of list) {
          if (files.length >= MAX_SCAN_FILES) break;
          const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
          const stripped = rawRel.startsWith(`${rootName}/`)
            ? rawRel.slice(rootName.length + 1)
            : rawRel;
          const segments = stripped.split('/').filter(Boolean);
          if (segments.length > MAX_SCAN_DEPTH + 1) continue;
          if (segments.some((seg) => IGNORED_DIRS.has(seg))) continue;
          if (!isReadableTextFile(file.name, file.size)) continue;
          try {
            const content = await file.text();
            files.push({
              relativePath: stripped || file.name,
              name: file.name,
              content,
              size: file.size,
            });
          } catch {
            // skip unreadable file
          }
        }

        finish({
          name: rootName,
          rootPath: `/local/${rootName}`,
          files,
          source: 'webkitdirectory',
        });
      },
      { once: true },
    );

    document.body.appendChild(input);
    window.addEventListener('focus', handleWindowFocus, { once: true });
    input.click();
  });
}

/**
 * 调起系统原生本地目录选择器。
 * 取消选择返回 `null`；非取消异常会向上抛出或安全降级。
 */
export async function pickLocalDirectory(
  title = '选择本地工作区目录',
): Promise<PickedLocalDirectory | null> {
  if (isTauriRuntime()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        directory: true,
        multiple: false,
        title,
      });
      if (typeof selected === 'string' && selected.trim()) {
        const rootPath = selected.trim();
        return {
          name: basenameOfPath(rootPath),
          rootPath,
          files: [],
          source: 'tauri',
        };
      }
      return null;
    } catch {
      try {
        const picked = await tauriInvoke<string | null>('pick_directory');
        if (typeof picked === 'string' && picked.trim()) {
          const rootPath = picked.trim();
          return {
            name: basenameOfPath(rootPath),
            rootPath,
            files: [],
            source: 'tauri',
          };
        }
      } catch {
        // fall through to null
      }
      return null;
    }
  }

  // 浏览器环境：优先调用原生 File System Access API
  const win = typeof window !== 'undefined' ? (window as WindowWithDirectoryPicker) : null;
  if (win && typeof win.showDirectoryPicker === 'function') {
    try {
      const handle = await win.showDirectoryPicker({ mode: 'read' });
      const files = await scanDirectoryHandle(handle);
      return {
        name: handle.name,
        rootPath: `/local/${handle.name}`,
        files,
        source: 'fs-access',
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      // 非取消错误（如安全上下文受限）降级到 webkitdirectory
    }
  }

  return pickDirectoryViaWebkitInput();
}

/**
 * 调起系统原生本地多文件选择器（用于知识库文档导入等）。
 */
export async function pickLocalFiles(options?: {
  title?: string;
  accept?: string;
}): Promise<PickedLocalFilesResult | null> {
  const title = options?.title ?? '选择本地文档';
  const accept =
    options?.accept ??
    '.md,.markdown,.txt,.json,.ts,.tsx,.js,.jsx,.py,.rs,.go,.css,.html,.yaml,.yml,.csv,.pdf,.docx,.xlsx';

  if (isTauriRuntime()) {
    const dialogMod = await import('@tauri-apps/plugin-dialog');
    const selected = await dialogMod.open({
      multiple: true,
      directory: false,
      title,
    });
    if (!selected) return null;
    const paths = (Array.isArray(selected) ? selected : [selected])
      .map((p) => p.trim())
      .filter(Boolean);
    if (paths.length === 0) return null;
    return { paths, files: [], source: 'tauri' };
  }

  if (typeof document === 'undefined') return null;

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = accept;
    input.style.display = 'none';

    let settled = false;
    const finish = (result: PickedLocalFilesResult | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', handleFocus);
      input.remove();
      resolve(result);
    };

    const handleFocus = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 400);
    };

    input.addEventListener('cancel', () => finish(null), { once: true });
    input.addEventListener(
      'change',
      async () => {
        const list = input.files ? Array.from(input.files) : [];
        if (list.length === 0) {
          finish(null);
          return;
        }
        const files: PickedLocalFile[] = [];
        const paths: string[] = [];
        for (const file of list) {
          const virtualPath = `/local/uploads/${file.name}`;
          paths.push(virtualPath);
          try {
            const text = await file.text();
            files.push({
              relativePath: file.name,
              name: file.name,
              content: text.slice(0, 200_000),
              size: file.size,
            });
          } catch {
            files.push({
              relativePath: file.name,
              name: file.name,
              content: `本地文件 ${file.name}（${file.size} bytes）`,
              size: file.size,
            });
          }
        }
        finish({ paths, files, source: 'file-input' });
      },
      { once: true },
    );

    document.body.appendChild(input);
    window.addEventListener('focus', handleFocus, { once: true });
    input.click();
  });
}
