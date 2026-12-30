import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Channel } from '@tauri-apps/api/core';
import { check } from '@tauri-apps/plugin-updater';

// 显式使用真实的 @tauri-apps/api/core + @tauri-apps/plugin-updater 链路，
// 通过 stub `window.__TAURI_INTERNALS__` 直接验证 Rust tauri 2.12 / updater 2.10 的真实 wire 协议。
vi.unmock('@tauri-apps/api/core');
vi.unmock('@tauri-apps/plugin-updater');

interface TauriInternalsMock {
  invoke: ReturnType<typeof vi.fn>;
  transformCallback: ReturnType<typeof vi.fn>;
  unregisterCallback: ReturnType<typeof vi.fn>;
}

const mockInternalsInvoke = vi.fn();
const mockUnregisterCallback = vi.fn();
const registeredCallbacks = new Map<number, (payload: unknown) => void>();
let nextCallbackId = 1;
let originalInternals: unknown;

function minorOf(version: string): string {
  const cleaned = version.replace(/^[^0-9]*/, '');
  const [major, minor] = cleaned.split('.');
  return `${major}.${minor}`;
}

function readCargoLockVersions(lockContent: string): Map<string, string> {
  const map = new Map<string, string>();
  const blocks = lockContent.split('[[package]]');
  for (const block of blocks) {
    const nameMatch = block.match(/^\s*name\s*=\s*"([^"]+)"/m);
    const versionMatch = block.match(/^\s*version\s*=\s*"([^"]+)"/m);
    if (nameMatch?.[1] && versionMatch?.[1]) {
      map.set(nameMatch[1], versionMatch[1]);
    }
  }
  return map;
}

describe('Tauri JS/Rust 插件协议与版本对齐回归', () => {
  beforeEach(() => {
    mockInternalsInvoke.mockReset();
    mockUnregisterCallback.mockReset();
    registeredCallbacks.clear();
    nextCallbackId = 1;

    const win = window as unknown as { __TAURI_INTERNALS__?: TauriInternalsMock };
    originalInternals = win.__TAURI_INTERNALS__;
    win.__TAURI_INTERNALS__ = {
      invoke: mockInternalsInvoke,
      transformCallback: vi.fn((cb: (payload: unknown) => void) => {
        const id = nextCallbackId++;
        registeredCallbacks.set(id, cb);
        return id;
      }),
      unregisterCallback: mockUnregisterCallback,
    };
  });

  afterEach(() => {
    const win = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (originalInternals === undefined) {
      delete win.__TAURI_INTERNALS__;
    } else {
      win.__TAURI_INTERNALS__ = originalInternals;
    }
  });

  it('真实 @tauri-apps/api Channel 正确解析 Rust tauri 2.12 的 { index, message } 与 { index, end: true } 帧（含乱序重排）', () => {
    const received: Array<{ event: string; text?: string }> = [];
    const channel = new Channel<{ event: string; text?: string }>();
    channel.onmessage = (msg) => {
      received.push(msg);
    };

    const rawCallback = registeredCallbacks.get(channel.id);
    expect(rawCallback).toBeDefined();

    // 模拟 Rust tauri::ipc::Channel 2.12.x 真实下发格式（使用 `index` 而非旧版 2.2 的 `id`）
    rawCallback!({ index: 0, message: { event: 'thinkingDelta', text: '思考中' } });
    // 故意乱序：index 2 先于 index 1 到达
    rawCallback!({ index: 2, message: { event: 'done' } });
    rawCallback!({ index: 1, message: { event: 'textDelta', text: '最终答复' } });
    rawCallback!({ index: 3, end: true });

    expect(received).toEqual([
      { event: 'thinkingDelta', text: '思考中' },
      { event: 'textDelta', text: '最终答复' },
      { event: 'done' },
    ]);
    expect(mockUnregisterCallback).toHaveBeenCalledWith(channel.id);
  });

  it('真实 @tauri-apps/plugin-updater 处理 Rust 2.10 返回 null（已是最新版本）不抛 null.available 异常', async () => {
    mockInternalsInvoke.mockResolvedValueOnce(null);

    const result = await check({ timeout: 15_000 });

    expect(result).toBeNull();
    expect(mockInternalsInvoke).toHaveBeenCalledWith(
      'plugin:updater|check',
      { timeout: 15_000 },
      undefined,
    );
  });

  it('真实 @tauri-apps/plugin-updater 处理 Rust 2.10 返回无 available 字段的 Metadata 正常构造 Update', async () => {
    mockInternalsInvoke.mockResolvedValueOnce({
      rid: 42,
      currentVersion: '2.1.1',
      version: '2.1.2',
      date: '2026-12-30T01:00:00Z',
      body: '修复更新器版本对齐',
      rawJson: { version: '2.1.2' },
    });

    const result = await check({ timeout: 15_000 });

    expect(result).not.toBeNull();
    expect(result?.available).toBe(true);
    expect(result?.version).toBe('2.1.2');
    expect(result?.currentVersion).toBe('2.1.1');
    expect(result?.body).toBe('修复更新器版本对齐');
  });

  it('package.json 中所有 @tauri-apps/plugin-* 与 Cargo.lock 中对应 Rust crate 保持同次版本对齐', () => {
    const root = resolve(process.cwd());
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const cargoLock = readCargoLockVersions(
      readFileSync(resolve(root, 'src-tauri/Cargo.lock'), 'utf8'),
    );

    const pairs: Array<[string, string]> = [
      ['@tauri-apps/api', 'tauri'],
      ['@tauri-apps/plugin-dialog', 'tauri-plugin-dialog'],
      ['@tauri-apps/plugin-fs', 'tauri-plugin-fs'],
      ['@tauri-apps/plugin-process', 'tauri-plugin-process'],
      ['@tauri-apps/plugin-sql', 'tauri-plugin-sql'],
      ['@tauri-apps/plugin-store', 'tauri-plugin-store'],
      ['@tauri-apps/plugin-updater', 'tauri-plugin-updater'],
    ];

    for (const [jsName, rustName] of pairs) {
      const jsSpec = pkg.dependencies[jsName];
      const rustVer = cargoLock.get(rustName);
      expect(jsSpec, `missing ${jsName} in package.json`).toBeTruthy();
      expect(rustVer, `missing ${rustName} in Cargo.lock`).toBeTruthy();
      expect(
        minorOf(jsSpec!),
        `${jsName} (${jsSpec}) must match minor version of ${rustName} (${rustVer})`,
      ).toBe(minorOf(rustVer!));
    }
  });
});
