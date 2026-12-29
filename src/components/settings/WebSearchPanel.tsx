import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  GlobeIcon,
  PlayIcon,
  SearchIcon,
  Trash2Icon,
} from 'lucide-react';

import {
  deleteApiKey,
  getApiKey,
  getApiKeyStatus,
  setApiKey,
  type ApiKeyStatus,
} from '@/lib/keyring';
import { openExternalUrl } from '@/lib/external-links';
import { tauriInvoke } from '@/lib/tauri-bridge';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import type { WebSearchEngine, WebSearchHit } from '@/types/workstation';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

interface SearchEngineOption {
  id: WebSearchEngine;
  name: string;
  tag: string;
  description: string;
  needsKey: boolean;
  needsBaseUrl: boolean;
  helpUrl?: string;
  helpLabel?: string;
  keyPlaceholder?: string;
}

const SEARCH_ENGINES: readonly SearchEngineOption[] = [
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    tag: '免 Key 默认',
    description: '零配置开箱即用，由本机桌面端直接发起隐私检索。',
    needsKey: false,
    needsBaseUrl: false,
  },
  {
    id: 'tavily',
    name: 'Tavily AI Search',
    tag: 'AI 检索优化',
    description: '专为 LLM Agent 打造的语义搜索引擎，摘要结构更干净。',
    needsKey: true,
    needsBaseUrl: false,
    helpUrl: 'https://app.tavily.com',
    helpLabel: 'app.tavily.com',
    keyPlaceholder: 'tvly-...',
  },
  {
    id: 'brave',
    name: 'Brave Search',
    tag: '独立网页索引',
    description: '高召回率独立搜索索引，适合英文技术文档与最新资讯。',
    needsKey: true,
    needsBaseUrl: false,
    helpUrl: 'https://api.search.brave.com',
    helpLabel: 'api.search.brave.com',
    keyPlaceholder: 'BSA...',
  },
  {
    id: 'searxng',
    name: 'SearXNG 自建',
    tag: '私有部署',
    description: '连接团队或个人部署的 SearXNG 元搜索实例，完全自主可控。',
    needsKey: false,
    needsBaseUrl: true,
    helpUrl: 'https://docs.searxng.org',
    helpLabel: 'docs.searxng.org',
  },
];

const MAX_RESULTS_OPTIONS = [3, 5, 8, 10] as const;

type WebSearchKeyId = `web_search_${WebSearchEngine}`;

function webSearchKeyId(engine: WebSearchEngine): WebSearchKeyId {
  return `web_search_${engine}`;
}

const EMPTY_KEY_STATUS: ApiKeyStatus = {
  configured: false,
  preview: null,
  metadataKnown: true,
};

interface SearchTestState {
  kind: 'idle' | 'ok' | 'error';
  latencyMs?: number;
  hits?: WebSearchHit[];
  message?: string;
}

export function WebSearchPanel() {
  const webSearchProvider = useSettingsStore((s) => s.webSearchProvider);
  const setWebSearchProvider = useSettingsStore((s) => s.setWebSearchProvider);
  const legacyWebSearchApiKey = useSettingsStore((s) => s.webSearchApiKey);
  const setLegacyWebSearchApiKey = useSettingsStore((s) => s.setWebSearchApiKey);
  const webSearchBaseUrl = useSettingsStore((s) => s.webSearchBaseUrl);
  const setWebSearchBaseUrl = useSettingsStore((s) => s.setWebSearchBaseUrl);
  const webSearchMaxResults = useSettingsStore((s) => s.webSearchMaxResults);
  const setWebSearchMaxResults = useSettingsStore((s) => s.setWebSearchMaxResults);
  const webFetchEnabled = useSettingsStore((s) => s.webFetchEnabled);
  const setWebFetchEnabled = useSettingsStore((s) => s.setWebFetchEnabled);

  const disabledTools = useToolsStore((s) => s.disabled);
  const setToolDisabled = useToolsStore((s) => s.setDisabled);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus>(EMPTY_KEY_STATUS);
  const [keySaving, setKeySaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [confirmClearKey, setConfirmClearKey] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testState, setTestState] = useState<SearchTestState>({ kind: 'idle' });

  const activeEngine =
    SEARCH_ENGINES.find((item) => item.id === webSearchProvider) ?? SEARCH_ENGINES[0]!;

  const isWebFetchActive = webFetchEnabled && !disabledTools.includes('web_fetch');

  const refreshKeyStatus = useCallback(async (engine: WebSearchEngine) => {
    const engineMeta = SEARCH_ENGINES.find((item) => item.id === engine);
    if (!engineMeta?.needsKey) {
      setKeyStatus(EMPTY_KEY_STATUS);
      setKeyError(null);
      return;
    }

    const keyId = webSearchKeyId(engine);
    setKeyError(null);
    try {
      const status = await getApiKeyStatus(keyId);
      if (status && typeof status.configured === 'boolean') {
        setKeyStatus(status);
        // 若旧版本 localStorage 残留明文搜索密钥，自动静默迁入本机安全存储并清空明文
        const legacy = useSettingsStore.getState().webSearchApiKey.trim();
        if (!status.configured && legacy) {
          try {
            await setApiKey(keyId, legacy);
            setLegacyWebSearchApiKey('');
            const nextStatus = await getApiKeyStatus(keyId);
            if (nextStatus && typeof nextStatus.configured === 'boolean') {
              setKeyStatus(nextStatus);
            }
          } catch {
            // 迁移失败时不阻塞页面加载
          }
        }
      } else {
        setKeyStatus(EMPTY_KEY_STATUS);
      }
    } catch {
      setKeyStatus(EMPTY_KEY_STATUS);
    }
  }, [setLegacyWebSearchApiKey]);

  useEffect(() => {
    setApiKeyInput('');
    setShowKey(false);
    setTestState({ kind: 'idle' });
    void refreshKeyStatus(webSearchProvider);
  }, [refreshKeyStatus, webSearchProvider]);

  // 清除旧版遗留的明文 Key（即便用户切到免 Key 引擎也不再明文驻留）
  useEffect(() => {
    if (!activeEngine.needsKey && legacyWebSearchApiKey) {
      setLegacyWebSearchApiKey('');
    }
  }, [activeEngine.needsKey, legacyWebSearchApiKey, setLegacyWebSearchApiKey]);

  const handleSaveKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed || !activeEngine.needsKey) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      const keyId = webSearchKeyId(webSearchProvider);
      await setApiKey(keyId, trimmed);
      // 确保不在 localStorage 留存明文
      if (useSettingsStore.getState().webSearchApiKey) {
        setLegacyWebSearchApiKey('');
      }
      setApiKeyInput('');
      await refreshKeyStatus(webSearchProvider);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const handleDeleteKey = async () => {
    if (!activeEngine.needsKey) return;
    setKeySaving(true);
    setKeyError(null);
    try {
      const keyId = webSearchKeyId(webSearchProvider);
      await deleteApiKey(keyId);
      if (useSettingsStore.getState().webSearchApiKey) {
        setLegacyWebSearchApiKey('');
      }
      setKeyStatus(EMPTY_KEY_STATUS);
      setTestState({ kind: 'idle' });
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : String(err));
    } finally {
      setKeySaving(false);
    }
  };

  const handleTestSearch = async () => {
    setTesting(true);
    setTestState({ kind: 'idle' });
    const startedAt = performance.now();

    try {
      let resolvedKey: string | undefined;
      if (activeEngine.needsKey) {
        const typed = apiKeyInput.trim();
        if (typed) {
          resolvedKey = typed;
        } else if (keyStatus.configured) {
          resolvedKey = await getApiKey(webSearchKeyId(webSearchProvider));
        }
        if (!resolvedKey?.trim()) {
          setTestState({
            kind: 'error',
            message: `请先输入或保存 ${activeEngine.name} API 密钥后再测试搜索`,
          });
          return;
        }
      }

      let resolvedBaseUrl: string | undefined;
      if (activeEngine.needsBaseUrl) {
        const rawUrl = webSearchBaseUrl.trim();
        if (!rawUrl) {
          setTestState({
            kind: 'error',
            message: '请先填写 SearXNG 实例地址后再测试搜索',
          });
          return;
        }
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('protocol');
          }
        } catch {
          setTestState({
            kind: 'error',
            message: 'SearXNG 实例地址格式无效，请使用 http:// 或 https://',
          });
          return;
        }
        resolvedBaseUrl = rawUrl;
      }

      const hits = await tauriInvoke<WebSearchHit[]>('web_search', {
        query: 'Claw AI desktop client',
        maxResults: webSearchMaxResults,
        provider: webSearchProvider,
        apiKey: resolvedKey,
        baseUrl: resolvedBaseUrl,
      });

      const list = Array.isArray(hits) ? hits : [];
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      setTestState({
        kind: 'ok',
        latencyMs,
        hits: list,
        message: `搜索正常 · ${latencyMs}ms · 返回 ${list.length} 条结果`,
      });
    } catch (err) {
      setTestState({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleToggleWebFetch = (enabled: boolean) => {
    setWebFetchEnabled(enabled);
    setToolDisabled('web_fetch', !enabled);
  };

  return (
    <div className="space-y-6">
      {/* Search Engine Cards */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <SearchIcon className="size-4 text-primary" />
          <h4 className="text-sm font-semibold">搜索引擎</h4>
        </div>

        <div className="grid auto-rows-fr gap-3 sm:grid-cols-2">
          {SEARCH_ENGINES.map((engine) => {
            const selected = engine.id === webSearchProvider;
            return (
              <button
                key={engine.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setWebSearchProvider(engine.id)}
                className={cn(
                  'relative flex h-full flex-col justify-between rounded-xl border p-4 text-left transition-all',
                  selected
                    ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
                    : 'border-border bg-card hover:border-primary/40 hover:bg-muted/25',
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {engine.name}
                    </span>
                    <Badge
                      variant={selected ? 'default' : 'secondary'}
                      className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]"
                    >
                      {engine.tag}
                    </Badge>
                  </div>
                  {selected && (
                    <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
                  )}
                </div>
                <p className="mt-1.5 w-full text-xs leading-relaxed text-muted-foreground">
                  {engine.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Engine Credentials / Base URL + Connectivity Test */}
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GlobeIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{activeEngine.name} 连接配置</h4>
            {activeEngine.needsKey && keyStatus.configured && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <CheckCircle2Icon className="size-3" />
                已配置
              </span>
            )}
          </div>
          {activeEngine.helpUrl && (
            <a
              href={activeEngine.helpUrl}
              onClick={(e) => {
                e.preventDefault();
                void openExternalUrl(activeEngine.helpUrl!);
              }}
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              {activeEngine.helpLabel}
              <ExternalLinkIcon className="size-3" />
            </a>
          )}
        </div>

        {activeEngine.needsKey ? (
          <div className="space-y-2">
            <Label htmlFor="web-search-api-key">API 密钥</Label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-48 flex-1">
                <Input
                  id="web-search-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  placeholder={
                    keyStatus.configured && keyStatus.preview
                      ? `已安全保存 (${keyStatus.preview})，输入新密钥可覆盖`
                      : (activeEngine.keyPlaceholder ?? '输入搜索服务 API Key')
                  }
                  autoComplete="off"
                  spellCheck={false}
                  className="pr-10 font-mono text-xs"
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    setKeyError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && apiKeyInput.trim()) {
                      e.preventDefault();
                      void handleSaveKey();
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={showKey ? '隐藏搜索密钥' : '显示搜索密钥'}
                  className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                className="shrink-0 whitespace-nowrap"
                disabled={keySaving || !apiKeyInput.trim()}
                onClick={() => void handleSaveKey()}
              >
                {keySaving && <Spinner size="sm" />}
                保存密钥
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <div className="flex items-center gap-2">
                {keyStatus.preview && (
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    {keyStatus.preview}
                  </code>
                )}
                <span>
                  密钥通过本机安全存储保存（不写入浏览器 localStorage）。
                </span>
              </div>
              {keyStatus.configured && (
                <button
                  type="button"
                  onClick={() => setConfirmClearKey(true)}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted-foreground hover:text-destructive"
                >
                  <Trash2Icon className="size-3" />
                  清除密钥
                </button>
              )}
            </div>
            {keyError && (
              <p role="alert" className="text-xs text-destructive">
                {keyError}
              </p>
            )}
          </div>
        ) : activeEngine.needsBaseUrl ? (
          <div className="space-y-1.5">
            <Label htmlFor="web-search-base-url">SearXNG 实例地址</Label>
            <Input
              id="web-search-base-url"
              value={webSearchBaseUrl}
              placeholder="https://searx.example.com"
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              onChange={(e) => setWebSearchBaseUrl(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              请确保目标 SearXNG 实例已开启 <code>format=json</code> 输出格式。
            </p>
          </div>
        ) : (
          <p className="rounded-lg bg-surface-subtle px-3 py-2.5 text-xs text-muted-foreground">
            DuckDuckGo 模式无需填写 API 密钥，模型调用 <code>web_search</code> 时会直接通过本机 Rust 引擎检索实时网页结果。
          </p>
        )}

        {/* Max Results + Test Search */}
        <div className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-xs font-medium">单次返回结果数量</Label>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {webSearchMaxResults} 条
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {MAX_RESULTS_OPTIONS.map((count) => {
                const active = webSearchMaxResults === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setWebSearchMaxResults(count)}
                    className={cn(
                      'min-w-14 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors tabular-nums',
                      active
                        ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                        : 'border-border bg-background text-foreground hover:bg-muted/60',
                    )}
                  >
                    {count} 条
                  </button>
                );
              })}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              disabled={testing || keySaving}
              onClick={() => void handleTestSearch()}
            >
              {testing ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
              测试搜索
            </Button>
          </div>

          {testState.kind === 'ok' && (
            <div
              role="status"
              data-testid="web-search-test-ok"
              className="space-y-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
            >
              <div className="flex items-center gap-1.5 font-medium tabular-nums">
                <CheckCircle2Icon className="size-3.5 shrink-0" />
                <span>✓ {testState.message}</span>
              </div>
              {testState.hits && testState.hits.length > 0 && (
                <ul className="space-y-0.5 pl-5 text-[11px] text-emerald-800/90 dark:text-emerald-200/90">
                  {testState.hits.slice(0, 2).map((hit) => (
                    <li key={hit.url} className="list-disc truncate">
                      <a
                        href={hit.url}
                        onClick={(e) => {
                          e.preventDefault();
                          void openExternalUrl(hit.url);
                        }}
                        className="hover:underline"
                      >
                        {hit.title || hit.url}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {testState.kind === 'error' && (
            <div
              role="alert"
              data-testid="web-search-test-error"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
              <span className="break-all">{testState.message}</span>
            </div>
          )}
        </div>
      </section>

      {/* Webpage Reader Toggle (Unified with ToolsSection web_fetch) */}
      <section className="flex items-center justify-between gap-4 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <FileTextIcon className="size-4" />
          </div>
          <div className="space-y-0.5">
            <Label htmlFor="web-fetch-switch" className="text-sm font-semibold">
              网页正文阅读器 (web_fetch)
            </Label>
            <p className="text-xs text-muted-foreground">
              自动将目标网页 HTML 清洗为结构化 Markdown 正文，供模型深度阅读文档与链接内容（与「内置工具与安全」中的 <code>web_fetch</code> 开关保持同步）。
            </p>
          </div>
        </div>
        <Switch
          id="web-fetch-switch"
          aria-label="启用网页正文阅读器"
          checked={isWebFetchActive}
          onCheckedChange={handleToggleWebFetch}
        />
      </section>

      <ConfirmDialog
        open={confirmClearKey}
        onOpenChange={setConfirmClearKey}
        title={`清除 ${activeEngine.name} API 密钥`}
        description="确认删除已保存的搜索引擎 API 密钥？"
        confirmText="删除"
        destructive
        onConfirm={handleDeleteKey}
      />
    </div>
  );
}
