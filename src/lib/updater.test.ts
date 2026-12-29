import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

import { isTauriRuntime } from '@/lib/tauri-bridge';
import {
  checkForUpdate,
  downloadAndInstallUpdate,
  relaunchForUpdate,
  type AvailableUpdate,
} from '@/lib/updater';

vi.mock('@/lib/tauri-bridge', () => ({
  isTauriRuntime: vi.fn(() => false),
}));

const mockedInvoke = vi.mocked(invoke);
const mockedIsTauriRuntime = vi.mocked(isTauriRuntime);
const mockedCheck = vi.mocked(check);
const mockedRelaunch = vi.mocked(relaunch);

function makeRawUpdate() {
  return {
    version: '0.2.0',
    date: '2026-06-12',
    body: '更新说明',
    downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  };
}

describe('updater lib', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedIsTauriRuntime.mockReset();
    mockedIsTauriRuntime.mockReturnValue(false);
    mockedCheck.mockReset();
    mockedRelaunch.mockReset();
    mockedRelaunch.mockResolvedValue(undefined);
  });

  it('检查到新版本时返回 normalized update', async () => {
    const rawUpdate = makeRawUpdate();
    mockedCheck.mockResolvedValue(rawUpdate as never);

    const result = await checkForUpdate({ silent: false });

    expect(result.status).toBe('available');
    if (result.status === 'available') {
      expect(result.update.version).toBe('0.2.0');
      expect(result.update.body).toBe('更新说明');
      expect(result.update.raw).toBe(rawUpdate);
    }
  });

  it('没有新版本时返回 not-available', async () => {
    mockedCheck.mockResolvedValue(null);

    const result = await checkForUpdate({ silent: false });

    expect(result).toEqual({
      status: 'not-available',
      message: '已是最新版本。',
    });
  });

  it('检查遇到网络错误且无系统代理时返回友好中文提示', async () => {
    mockedCheck.mockRejectedValue(
      new Error(
        'error sending request for url (https://github.com/luKorea/Claw/releases/latest/download/latest.json)',
      ),
    );

    const result = await checkForUpdate({ silent: true });

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.message).toContain('无法连接更新服务器');
    }
  });

  it('桌面端直连失败时自动探测系统代理并重试成功', async () => {
    const rawUpdate = makeRawUpdate();
    mockedIsTauriRuntime.mockReturnValue(true);
    mockedInvoke.mockResolvedValue('http://127.0.0.1:7897');
    mockedCheck
      .mockRejectedValueOnce(new Error('error sending request for url (...)'))
      .mockResolvedValueOnce(rawUpdate as never);

    const result = await checkForUpdate({ silent: false });

    expect(mockedInvoke).toHaveBeenCalledWith('get_system_proxy');
    expect(mockedCheck).toHaveBeenNthCalledWith(1, { timeout: 15_000 });
    expect(mockedCheck).toHaveBeenNthCalledWith(2, {
      proxy: 'http://127.0.0.1:7897',
      timeout: 20_000,
    });
    expect(result.status).toBe('available');
  });

  it('桌面端直连与系统代理均失败时提示双链路不可达', async () => {
    mockedIsTauriRuntime.mockReturnValue(true);
    mockedInvoke.mockResolvedValue('http://127.0.0.1:7897');
    mockedCheck.mockRejectedValue(new Error('error sending request for url (...)'));

    const result = await checkForUpdate({ silent: false });

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.message).toContain('直连与系统代理均无法连接更新服务器');
    }
  });

  it('下载并安装时上报进度', async () => {
    const rawUpdate = makeRawUpdate();
    rawUpdate.downloadAndInstall.mockImplementation(async (onEvent) => {
      onEvent?.({ event: 'Started', data: { contentLength: 100 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 25 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 75 } });
    });
    const update: AvailableUpdate = {
      version: '0.2.0',
      date: null,
      body: null,
      raw: rawUpdate,
    };
    const onProgress = vi.fn();

    const result = await downloadAndInstallUpdate(update, onProgress);

    expect(result).toEqual({ status: 'ready-to-restart' });
    expect(onProgress).toHaveBeenLastCalledWith({
      downloaded: 100,
      contentLength: 100,
      percent: 100,
    });
  });

  it('安装失败时返回 error', async () => {
    const rawUpdate = makeRawUpdate();
    rawUpdate.downloadAndInstall.mockRejectedValue(new Error('signature mismatch'));
    const update: AvailableUpdate = {
      version: '0.2.0',
      date: null,
      body: null,
      raw: rawUpdate,
    };

    const result = await downloadAndInstallUpdate(update, vi.fn());

    expect(result).toEqual({
      status: 'error',
      message: 'signature mismatch',
    });
  });

  it('重启应用时调用 process plugin relaunch', async () => {
    await relaunchForUpdate();

    expect(mockedRelaunch).toHaveBeenCalledTimes(1);
  });
});
