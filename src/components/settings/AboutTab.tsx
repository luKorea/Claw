/**
 * AboutTab — 关于与版本更新（Cherry Studio 桌面卡片风格）
 */

import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { ExternalLinkIcon, RefreshCwIcon, ShieldCheckIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { openExternalUrl } from '@/lib/external-links';
import {
  type AvailableUpdate,
  CLAW_RELEASES_DOWNLOAD_URL,
  checkForUpdate,
} from '@/lib/updater';

const BRAND_ICON_SRC = '/brand/final/claw-ui-mark.svg';
const FALLBACK_APP_VERSION = '2.1.1';

interface AboutTabProps {
  onUpdateAvailable?: (update: AvailableUpdate) => void;
}

export function AboutTab({ onUpdateAvailable }: AboutTabProps) {
  const [version, setVersion] = useState<string>(FALLBACK_APP_VERSION);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [updateMessageTone, setUpdateMessageTone] = useState<'muted' | 'destructive'>(
    'muted',
  );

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
