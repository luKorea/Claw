import { invoke } from '@tauri-apps/api/core';

import { isTauriRuntime } from '@/lib/tauri-bridge';

export interface SaveTextFileOptions {
  defaultPath: string;
  content: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

function sanitizeDownloadFilename(defaultPath: string): string {
  const base = defaultPath.split(/[/\\]/).pop() ?? '';
  const cleaned = base.replace(/[<>:"/\\|?*]/g, '-').trim();
  return cleaned || 'export.txt';
}

function inferMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return 'application/json;charset=utf-8';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown;charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml;charset=utf-8';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html;charset=utf-8';
  if (lower.endsWith('.csv')) return 'text/csv;charset=utf-8';
  return 'text/plain;charset=utf-8';
}

function triggerBrowserTextDownload(defaultPath: string, content: string): boolean {
  if (typeof document === 'undefined') return false;
  const filename = sanitizeDownloadFilename(defaultPath);
  const blob = new Blob([content], { type: inferMimeType(filename) });
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * 统一跨端文本文件保存对话框：
 * - Tauri 桌面端：弹出原生 `@tauri-apps/plugin-dialog` `save()` 对话框并通过 Rust `save_text_file` 落盘；用户取消返回 `false`。
 * - 浏览器预览模式：平滑降级为 Blob + `<a download>` 触发本地下载。
 */
export async function saveTextFileWithDialog(opts: SaveTextFileOptions): Promise<boolean> {
  if (isTauriRuntime()) {
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const selectedPath = await save({
        defaultPath: opts.defaultPath,
        filters: opts.filters,
      });
      if (!selectedPath) {
        return false;
      }
      await invoke<void>('save_text_file', {
        path: selectedPath,
        content: opts.content,
      });
      return true;
    } catch (err) {
      console.warn('[file-export] Tauri save dialog failed, falling back to browser download:', err);
    }
  }

  return triggerBrowserTextDownload(opts.defaultPath, opts.content);
}
