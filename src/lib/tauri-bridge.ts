/**
 * Tauri / Browser 双端桥接层 (Claw 2.0)
 *
 * - Tauri 运行时 (`'__TAURI_INTERNALS__' in window`)：透传真实 Rust IPC 与 Tauri 事件。
 * - Vitest 单元测试 (`MODE === 'test'` / `VITEST`)：直接走被 mock 的 `@tauri-apps/api/core` `invoke()`，
 *   100% 保留原有 344 个单测的断言行为（包括省略第 2 个参数的精确匹配）。
 * - 纯浏览器预览（`vite dev` / `vite preview` / Playwright 视觉 QA）：自动降级到
 *   有状态的 `browser-fallback.ts` 演示数据层 + 内存事件总线，零报错可交互。
 */

import { invoke } from '@tauri-apps/api/core';

import type * as BrowserFallbackModule from '@/lib/browser-fallback';

type EventHandler<T> = (payload: T) => void;

/** 浏览器演示降级模式的内置占位 API Key 常量（从 tauri-bridge 独立导出，避免把 2,500+ 行演示数据拉入主包）。 */
export const BROWSER_DEMO_API_KEY = 'sk-demo-browser-key';

const browserEventListeners = new Map<string, Set<EventHandler<unknown>>>();
let browserFallbackOverrideForTest: boolean | null = null;
let fallbackModPromise: Promise<typeof BrowserFallbackModule> | null = null;

function loadBrowserFallbackModule(): Promise<typeof BrowserFallbackModule> {
  if (!fallbackModPromise) {
    fallbackModPromise = import('@/lib/browser-fallback').catch((err) => {
      fallbackModPromise = null;
      throw err;
    });
  }
  return fallbackModPromise;
}

/** 检测当前是否运行在真实 Tauri 桌面容器内。 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** 检测当前是否处于 Vitest 自动化测试环境。 */
export function isTestRuntime(): boolean {
  const metaEnv = import.meta.env as { MODE?: string; VITEST?: string | boolean } | undefined;
  if (metaEnv?.MODE === 'test' || Boolean(metaEnv?.VITEST)) {
    return true;
  }
  return (
    typeof process !== 'undefined' &&
    typeof process.env === 'object' &&
    Boolean(process.env.VITEST)
  );
}

/** 是否应走浏览器演示降级层（非 Tauri 且非 Vitest，或单测显式强制开启）。 */
export function shouldUseBrowserFallback(): boolean {
  if (browserFallbackOverrideForTest !== null) {
    return browserFallbackOverrideForTest;
  }
  return !isTauriRuntime() && !isTestRuntime();
}

/** 仅供单元测试切换浏览器降级开关。 */
export function setBrowserFallbackOverrideForTest(enabled: boolean | null): void {
  browserFallbackOverrideForTest = enabled;
}

/** 向浏览器演示事件总线广播事件（模拟 Tauri event）。 */
export function emitBrowserEvent<T>(eventName: string, payload: T): void {
  const listeners = browserEventListeners.get(eventName);
  if (!listeners) return;
  for (const handler of listeners) {
    try {
      handler(payload);
    } catch (err) {
      console.warn(`[tauri-bridge] listener for ${eventName} threw:`, err);
    }
  }
}

/** 统一 IPC 调用入口：保持 1 参数与 2 参数调用形式完全兼容旧测试。 */
export async function tauriInvoke<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (shouldUseBrowserFallback()) {
    const { handleBrowserFallbackInvoke } = await loadBrowserFallbackModule();
    return handleBrowserFallbackInvoke<T>(command, args, emitBrowserEvent);
  }
  if (args === undefined) {
    return invoke<T>(command);
  }
  return invoke<T>(command, args);
}

/** 统一事件监听入口：Tauri 走 `@tauri-apps/api/event`，浏览器走内存事件总线。 */
export async function tauriListen<T>(
  eventName: string,
  handler: EventHandler<T>,
): Promise<() => void> {
  if (shouldUseBrowserFallback()) {
    let set = browserEventListeners.get(eventName);
    if (!set) {
      set = new Set();
      browserEventListeners.set(eventName, set);
    }
    const wrapped = handler as EventHandler<unknown>;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  if (!isTauriRuntime()) {
    return () => {};
  }

  try {
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<T>(eventName, (event) => {
      handler(event.payload);
    });
    return unlisten;
  } catch (err) {
    console.warn(`[tauri-bridge] failed to listen on ${eventName}:`, err);
    return () => {};
  }
}
