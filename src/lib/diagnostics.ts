import { invoke } from '@tauri-apps/api/core';

import { saveTextFileWithDialog } from '@/lib/file-export';
import { shouldUseBrowserFallback } from '@/lib/tauri-bridge';

export interface DiagnosticsExportResult {
  path: string;
  lineCount: number;
  redactedSecrets: number;
  sizeBytes: number;
}

/** 导出已全面脱敏的诊断信息包（应用版本、平台、代理状态、表计数、脱敏 Provider 主机名与最近 300 行日志）。 */
export async function exportDiagnosticsBundle(
  path?: string,
): Promise<DiagnosticsExportResult> {
  if (shouldUseBrowserFallback()) {
    const previewBundle = JSON.stringify(
      {
        format: 'claw-diagnostics-v1',
        exportedAt: new Date().toISOString(),
        runtime: 'browser-preview',
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      },
      null,
      2,
    );
    const filename = path?.trim() || 'claw-diagnostics-preview.json';
    await saveTextFileWithDialog({
      defaultPath: filename,
      content: previewBundle,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    return {
      path: filename,
      lineCount: previewBundle.split('\n').length,
      redactedSecrets: 0,
      sizeBytes: new TextEncoder().encode(previewBundle).length,
    };
  }

  const trimmedPath = path?.trim();
  return invoke<DiagnosticsExportResult>(
    'export_diagnostics_bundle',
    trimmedPath ? { path: trimmedPath } : {},
  );
}

/** 确保本地日志目录存在并在系统文件管理器（Finder / Explorer / xdg-open）中打开。 */
export async function openLogsDirectory(): Promise<string> {
  if (shouldUseBrowserFallback()) {
    return '';
  }
  return invoke<string>('open_logs_directory');
}
