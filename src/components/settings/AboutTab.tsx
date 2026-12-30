/**
 * AboutTab — 关于与版本更新、诊断与支持（Cherry Studio 桌面卡片风格）
 */

import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import {
  BugIcon,
  CheckCircle2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  LifeBuoyIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  XCircleIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  exportDiagnosticsBundle,
  openLogsDirectory,
  type DiagnosticsExportResult,
} from '@/lib/diagnostics';
import { openExternalUrl } from '@/lib/external-links';
import { resolveLocale } from '@/lib/i18n';
import {
  type AvailableUpdate,
  CLAW_RELEASES_DOWNLOAD_URL,
  checkForUpdate,
} from '@/lib/updater';
import { useSettingsStore } from '@/stores/settings';

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';
const FALLBACK_APP_VERSION = '2.1.2';
const CLAW_ISSUES_NEW_URL = 'https://github.com/luKorea/Claw/issues/new';
// 与 WhatsNewDialog.tsx 的 OPEN_WHATS_NEW_EVENT 保持同值，避免静态引入懒加载弹窗破坏分包隔离
const OPEN_WHATS_NEW_EVENT = 'claw:open-whats-new';

interface AboutTabProps {
  onUpdateAvailable?: (update: AvailableUpdate) => void;
}

function getFileBasename(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

export function AboutTab({ onUpdateAvailable }: AboutTabProps) {
  const locale = useSettingsStore((s) => s.locale);
  const isEn = resolveLocale(locale) === 'en-US';
  const [version, setVersion] = useState<string>(FALLBACK_APP_VERSION);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateMessageTone, setUpdateMessageTone] = useState<'muted' | 'destructive'>(
    'muted',
  );

  const [exportingDiagnostics, setExportingDiagnostics] = useState(false);
  const [openingLogs, setOpeningLogs] = useState(false);
  const [diagnosticsResult, setDiagnosticsResult] =
    useState<DiagnosticsExportResult | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    void getVersion()
      .then((appVersion) => {
        if (mounted && appVersion) setVersion(appVersion);
      })
      .catch(() => {
        if (mounted) setVersion(FALLBACK_APP_VERSION);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateMessage(null);

    const result = await checkForUpdate({ silent: false });
    setCheckingUpdate(false);

    if (result.status === 'available') {
      setUpdateMessage(`发现新版本 v${result.update.version}`);
      setUpdateMessageTone('muted');
      onUpdateAvailable?.(result.update);
      return;
    }

    setUpdateMessage(result.message);
    setUpdateMessageTone(result.status === 'error' ? 'destructive' : 'muted');
  };

  const handleExportDiagnostics = async () => {
    if (exportingDiagnostics) return;
    setExportingDiagnostics(true);
    setDiagnosticsError(null);
    setDiagnosticsResult(null);
    try {
      const result = await exportDiagnosticsBundle();
      setDiagnosticsResult(result);
    } catch (err) {
      setDiagnosticsError(
        err instanceof Error ? err.message : '导出脱敏诊断包失败，请重试',
      );
    } finally {
      setExportingDiagnostics(false);
    }
  };

  const handleOpenLogsDir = async () => {
    if (openingLogs) return;
    setOpeningLogs(true);
    setDiagnosticsError(null);
    try {
      await openLogsDirectory();
    } catch (err) {
      setDiagnosticsError(
        err instanceof Error ? err.message : '打开日志目录失败，请重试',
      );
    } finally {
      setOpeningLogs(false);
    }
  };

  const handleOpenWhatsNew = () => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(OPEN_WHATS_NEW_EVENT));
  };

  return (
    <div className="space-y-4 text-sm">
      {/* App Hero Card */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="flex items-center gap-3.5">
          <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl border border-border bg-background shadow-2xs dark:border-white/12 dark:bg-neutral-900">
            <img
              src={BRAND_ICON_SRC}
              alt="Claw"
              className="size-10 select-none"
              draggable={false}
            />
          </div>
          <div>
            <p className="text-base">
              <strong>Claw</strong>{' '}
              <span className="font-mono text-sm text-muted-foreground tabular-nums">
                {`v${version}`}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              多 Provider AI 桌面客户端 · Tauri 2 + React 19 + TypeScript
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="about-whats-new-btn"
            onClick={handleOpenWhatsNew}
          >
            <SparklesIcon className="size-3.5" />
            {isEn ? "What's New" : '更新日志'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCheckUpdate()}
            disabled={checkingUpdate}
          >
            {checkingUpdate ? (
              <Spinner size="sm" />
            ) : (
              <RefreshCwIcon className="size-3.5" />
            )}
            检查更新
          </Button>
          {updateMessage && (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={
                  updateMessageTone === 'destructive'
                    ? 'text-xs text-destructive'
                    : 'text-xs text-muted-foreground'
                }
              >
                {updateMessage}
              </span>
              {updateMessageTone === 'destructive' && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0 text-xs"
                  onClick={() => void openExternalUrl(CLAW_RELEASES_DOWNLOAD_URL)}
                >
                  手动下载最新版
                  <ExternalLinkIcon className="ml-1 size-3" />
                </Button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Diagnostics & Support Card */}
      <section
        data-testid="diagnostics-card"
        className="space-y-3.5 rounded-xl border bg-card p-5 shadow-2xs"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <LifeBuoyIcon className="size-4 text-primary" />
          诊断与支持
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          排查模型连接、网络代理或 MCP 扩展异常时，可一键导出诊断日志包。导出前会自动脱敏所有 API Key、Bearer Token 与账户凭据。
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="导出脱敏诊断包"
            disabled={exportingDiagnostics}
            onClick={() => void handleExportDiagnostics()}
          >
            {exportingDiagnostics ? (
              <Spinner size="sm" />
            ) : (
              <DownloadIcon className="size-3.5" />
            )}
            导出脱敏诊断包
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="打开日志目录"
            disabled={openingLogs}
            onClick={() => void handleOpenLogsDir()}
          >
            {openingLogs ? (
              <Spinner size="sm" />
            ) : (
              <FolderOpenIcon className="size-3.5" />
            )}
            打开日志目录
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void openExternalUrl(CLAW_ISSUES_NEW_URL)}
          >
            <BugIcon className="size-3.5" />
            反馈问题
            <ExternalLinkIcon className="size-3" />
          </Button>
        </div>

        {diagnosticsResult && (
          <div
            role="status"
            data-testid="diagnostics-export-success"
            title={diagnosticsResult.path}
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
          >
            <CheckCircle2Icon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">
              已导出诊断包{' '}
              <code className="rounded bg-background/70 px-1 py-0.5 font-mono text-[11px] text-foreground">
                {getFileBasename(diagnosticsResult.path)}
              </code>{' '}
              · 共 {diagnosticsResult.lineCount} 行 · 已自动脱敏{' '}
              {diagnosticsResult.redactedSecrets} 处敏感凭据
            </span>
          </div>
        )}

        {diagnosticsError && (
          <div
            role="alert"
            data-testid="diagnostics-error"
            className="claw-panel-enter flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
          >
            <XCircleIcon className="mt-0.5 size-3.5 shrink-0" />
            <span className="break-all">{diagnosticsError}</span>
          </div>
        )}
      </section>

      {/* Architecture & Privacy Card */}
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <ShieldCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
          本地优先架构与隐私承诺
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          支持 Anthropic / DeepSeek / OpenAI / MiniMax，以及 Google Gemini 等任意 OpenAI / Anthropic 兼容网关与本机 Ollama / LM Studio。
          本地存储所有数据，API Key 保存在本机 Claw 配置文件中，不会上传任何第三方中转服务器。
        </p>
        <p className="text-xs text-muted-foreground">
          使用 Tauri 2 + React 19 + TypeScript 构建，SQLite WAL 本地持久化会话、知识库与长期记忆。
        </p>
        <div className="border-t pt-3 text-xs text-muted-foreground">
          开源仓库：
          <a
            className="inline-flex items-center gap-1 text-primary hover:underline"
            href="https://github.com/luKorea/Claw"
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl('https://github.com/luKorea/Claw');
            }}
          >
            https://github.com/luKorea/Claw
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>
      </section>
    </div>
  );
}
