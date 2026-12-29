import { invoke } from '@tauri-apps/api/core';

import { isTauriRuntime } from '@/lib/tauri-bridge';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * 校验并标准化外部链接，仅允许 http / https / mailto 协议，拦截 javascript: / file: / data: 等危险协议。
 */
export function sanitizeExternalUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * 在 Tauri 桌面端通过系统默认浏览器安全打开外部链接，失败或纯浏览器模式平滑降级为 `window.open`。
 * 仅放行 `http:`、`https:` 与 `mailto:` 协议。
 */
export async function openExternalUrl(url: string): Promise<void> {
  const safeUrl = sanitizeExternalUrl(url);
  if (!safeUrl) {
    console.warn(`[external-links] Blocked disallowed or invalid URL: ${url}`);
    return;
  }

  if (isTauriRuntime()) {
    try {
      await invoke<void>('open_external_url', { url: safeUrl });
      return;
    } catch (err) {
      console.warn('[external-links] invoke open_external_url failed, falling back to window.open:', err);
    }
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }
}
