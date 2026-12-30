import { invoke } from '@tauri-apps/api/core';

import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';
import type { NetworkProxyMode } from '@/types/workstation';

export interface NetworkProxyConfig {
  mode: NetworkProxyMode;
  customUrl: string;
  noProxy: string;
}

export interface ProxyTestResult {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  effectiveProxy: string | null;
  message: string;
}

/** 将全局网络代理配置同步到 Rust 后端进程状态，所有后续 reqwest 请求自动生效。 */
export async function syncNetworkProxyConfig(config: NetworkProxyConfig): Promise<void> {
  if (shouldUseBrowserFallback()) {
    return;
  }
  await invoke<NetworkProxyConfig>('set_network_proxy_config', { config });
}

/** 通过 Rust 后端使用指定代理配置探测外网连通性与往返延迟。 */
export async function testNetworkProxy(
  config: NetworkProxyConfig,
  targetUrl?: string,
): Promise<ProxyTestResult> {
  if (shouldUseBrowserFallback()) {
    return {
      ok: true,
      statusCode: 200,
      latencyMs: 12,
      effectiveProxy: config.mode === 'custom' ? config.customUrl.trim() || null : null,
      message: '浏览器预览模式：请在桌面客户端中执行真实代理连通性测试',
    };
  }
  const trimmedTarget = targetUrl?.trim();
  return invoke<ProxyTestResult>(
    'test_network_proxy',
    trimmedTarget ? { config, targetUrl: trimmedTarget } : { config },
  );
}

/** 探测操作系统当前配置的系统代理地址（macOS scutil / Windows Registry / 环境变量）。 */
export async function detectOsSystemProxy(): Promise<string | null> {
  if (shouldUseBrowserFallback()) {
    return null;
  }
  return invoke<string | null>('get_system_proxy');
}
