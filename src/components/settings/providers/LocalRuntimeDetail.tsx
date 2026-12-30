import { useState } from 'react';
import {
  CpuIcon,
  ExternalLinkIcon,
  LinkIcon,
  RefreshCwIcon,
} from 'lucide-react';

import { openExternalUrl } from '@/lib/external-links';
import type { CustomProvider } from '@/stores/customProviders';
import type { CustomProviderId } from '@/types/providers';
import type { LocalModelDiscovery, LocalModelRuntime } from '@/types/workstation';
import { cn } from '@/lib/utils';
import {
  LOCAL_RUNTIME_META,
  buildEndpointPreview,
} from '@/components/settings/providerCatalog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

export interface LocalRuntimeDetailProps {
  runtime: LocalModelRuntime;
  discovery: LocalModelDiscovery | null;
  scanning: boolean;
  existingCustom: CustomProvider | null;
  onRescan: () => Promise<void>;
  onActivate: (discovery: LocalModelDiscovery) => Promise<void>;
  onOpenExisting: (id: CustomProviderId) => void;
}

/** 本地运行时（Ollama / LM Studio）详情面板。 */
export function LocalRuntimeDetail({
  runtime,
  discovery,
  scanning,
  existingCustom,
  onRescan,
  onActivate,
  onOpenExisting,
}: LocalRuntimeDetailProps) {
  const meta = LOCAL_RUNTIME_META[runtime];
  const [activating, setActivating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseUrl = discovery?.baseUrl ?? meta.defaultBaseUrl;
  const available = Boolean(discovery?.available);
  const detectedModels = discovery?.models ?? [];

  const handleActivate = async () => {
    setActivating(true);
    setError(null);
    try {
      await onActivate(
        discovery ?? {
          runtime,
          baseUrl,
          available: true,
          models: detectedModels,
        },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActivating(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border text-sm font-bold',
              meta.accentBg,
              meta.accentText,
              meta.accentBorder,
            )}
          >
            {meta.monogram}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold">{meta.label}</h3>
              <Badge
                variant="outline"
                className={cn(
                  'shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]',
                  available
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                    : 'text-muted-foreground',
                )}
              >
                {available
                  ? `运行中 · ${detectedModels.length} 个模型`
                  : '未检测到服务'}
              </Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{meta.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            disabled={scanning}
            onClick={() => void onRescan()}
          >
            {scanning ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
            重新探测
          </Button>
          {existingCustom ? (
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              onClick={() => onOpenExisting(existingCustom.id)}
            >
              管理已接入配置
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={!available || activating}
              onClick={() => void handleActivate()}
            >
              {activating && <Spinner size="sm" />}
              一键启用本地服务
            </Button>
          )}
        </div>
      </div>

      <section className="space-y-2 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center gap-2">
          <LinkIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">本机探测地址</h4>
        </div>
        <div className="rounded-md border bg-surface-subtle px-3 py-2 font-mono text-xs text-foreground">
          {baseUrl}
        </div>
        <p className="font-mono text-[11px] text-muted-foreground">
          预览：{buildEndpointPreview(baseUrl, 'openai-compatible')}
        </p>
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CpuIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold tabular-nums">
              已探测模型 ({detectedModels.length})
            </h4>
          </div>
          <a
            href={meta.docsUrl}
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(meta.docsUrl);
            }}
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            安装指引
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>

        {detectedModels.length === 0 ? (
          <div className="rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
            {scanning
              ? `正在扫描本机 ${meta.label} 端口…`
              : `未探测到运行中的 ${meta.label} 实例，启动后点击「重新探测」即可一键激活。`}
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {detectedModels.map((modelId) => (
              <div
                key={modelId}
                className="flex items-center justify-between px-3 py-2 text-xs"
              >
                <span className="font-mono font-medium">{modelId}</span>
                <Badge variant="secondary" className="text-[10px]">
                  本地离线
                </Badge>
              </div>
            ))}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}
      </section>
    </div>
  );
}
