import { invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';

import { isTauriRuntime } from '@/lib/tauri-bridge';

export const CLAW_RELEASES_DOWNLOAD_URL = 'https://korealu.top/claw-releases/';
export const CLAW_GITHUB_RELEASES_URL = 'https://github.com/luKorea/Claw/releases/latest';

const DIRECT_CHECK_TIMEOUT_MS = 15_000;
const PROXY_CHECK_TIMEOUT_MS = 20_000;

export type UpdateCheckStatus = 'available' | 'not-available' | 'error';
export type UpdateInstallStatus = 'ready-to-restart' | 'error';

export interface UpdateProgress {
  downloaded: number;
  contentLength: number | null;
  percent: number | null;
}

type UpdaterDownloadEvent =
  | {
      event: 'Started';
      data: {
        contentLength?: number;
      };
    }
  | {
      event: 'Progress';
      data: {
        chunkLength: number;
      };
    }
  | {
      event: 'Finished';
      data?: unknown;
    };

interface PluginUpdate {
  version: string;
  date?: string;
  body?: string;
  downloadAndInstall: (onEvent?: (event: UpdaterDownloadEvent) => void) => Promise<void>;
}

export interface AvailableUpdate {
  version: string;
  date: string | null;
  body: string | null;
  raw: PluginUpdate;
}

export interface CheckForUpdateOptions {
  silent: boolean;
}

export type UpdateCheckResult =
  | {
      status: 'available';
      update: AvailableUpdate;
      message?: string;
    }
  | {
      status: 'not-available';
      message: string;
    }
  | {
      status: 'error';
      message: string;
    };

export type UpdateInstallResult =
  | {
      status: 'ready-to-restart';
    }
  | {
      status: 'error';
      message: string;
    };

function extractRawErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return '';
}

function isLikelyNetworkError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('error sending request') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('connection refused') ||
    lower.includes('connection reset') ||
    lower.includes('dns') ||
    lower.includes('tls') ||
    lower.includes('ssl') ||
    lower.includes('http2') ||
    lower.includes('network') ||
    lower.includes('proxy') ||
    lower.includes('eof') ||
    lower.includes('could not fetch a valid release json')
  );
}

function formatUpdaterError(error: unknown, triedProxy: boolean): string {
  const raw = extractRawErrorMessage(error);
  if (!raw) return '检查更新失败，请稍后重试。';
  if (isLikelyNetworkError(raw)) {
    return triedProxy
      ? '直连与系统代理均无法连接更新服务器，请检查网络或手动下载最新版。'
      : '无法连接更新服务器（可能受网络或代理限制），请检查网络或手动下载最新版。';
  }
  return raw;
}

async function detectSystemProxy(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const proxy = await invoke<string | null>('get_system_proxy');
    return typeof proxy === 'string' && proxy.trim() ? proxy.trim() : null;
  } catch {
    return null;
  }
}

function normalizeUpdate(raw: PluginUpdate): AvailableUpdate {
  return {
    version: raw.version,
    date: raw.date ?? null,
    body: raw.body ?? null,
    raw,
  };
}

/**
 * Checks the configured updater endpoints (domestic mirror first, GitHub fallback)
 * and automatically retries via the OS system proxy if direct connection fails.
 */
export async function checkForUpdate(
  _options: CheckForUpdateOptions,
): Promise<UpdateCheckResult> {
  let triedProxy = false;
  try {
    let update: PluginUpdate | null;
    try {
      update = (await check({ timeout: DIRECT_CHECK_TIMEOUT_MS })) as PluginUpdate | null;
    } catch (directError) {
      const directMsg = extractRawErrorMessage(directError);
      if (!isLikelyNetworkError(directMsg)) {
        throw directError;
      }
      const proxy = await detectSystemProxy();
      if (!proxy) {
        throw directError;
      }
      triedProxy = true;
      update = (await check({
        proxy,
        timeout: PROXY_CHECK_TIMEOUT_MS,
      })) as PluginUpdate | null;
    }

    if (!update) {
      return {
        status: 'not-available',
        message: '已是最新版本。',
      };
    }

    return {
      status: 'available',
      update: normalizeUpdate(update),
    };
  } catch (error) {
    return {
      status: 'error',
      message: formatUpdaterError(error, triedProxy),
    };
  }
}

/**
 * Downloads and installs a checked update while reporting byte progress.
 */
export async function downloadAndInstallUpdate(
  update: AvailableUpdate,
  onProgress: (progress: UpdateProgress) => void,
): Promise<UpdateInstallResult> {
  let downloaded = 0;
  let contentLength: number | null = null;

  try {
    await update.raw.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        downloaded = 0;
        contentLength = event.data.contentLength ?? null;
        onProgress({ downloaded, contentLength, percent: null });
        return;
      }

      if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        const percent =
          contentLength && contentLength > 0
            ? Math.min(100, Math.round((downloaded / contentLength) * 100))
            : null;
        onProgress({ downloaded, contentLength, percent });
      }
    });

    return { status: 'ready-to-restart' };
  } catch (error) {
    return {
      status: 'error',
      message: formatUpdaterError(error, false),
    };
  }
}

/**
 * Relaunches the app after an update has been installed.
 */
export async function relaunchForUpdate(): Promise<void> {
  await relaunch();
}
