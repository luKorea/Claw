import { useState } from 'react';
import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  GlobeIcon,
  SearchIcon,
} from 'lucide-react';

import { useSettingsStore } from '@/stores/settings';
import type { WebSearchEngine } from '@/types/workstation';
import { cn } from '@/lib/utils';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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

export function WebSearchPanel() {
  const webSearchProvider = useSettingsStore((s) => s.webSearchProvider);
  const setWebSearchProvider = useSettingsStore((s) => s.setWebSearchProvider);
  const webSearchApiKey = useSettingsStore((s) => s.webSearchApiKey);
  const setWebSearchApiKey = useSettingsStore((s) => s.setWebSearchApiKey);
  const webSearchBaseUrl = useSettingsStore((s) => s.webSearchBaseUrl);
  const setWebSearchBaseUrl = useSettingsStore((s) => s.setWebSearchBaseUrl);
  const webSearchMaxResults = useSettingsStore((s) => s.webSearchMaxResults);
  const setWebSearchMaxResults = useSettingsStore((s) => s.setWebSearchMaxResults);
  const webFetchEnabled = useSettingsStore((s) => s.webFetchEnabled);
  const setWebFetchEnabled = useSettingsStore((s) => s.setWebFetchEnabled);

  const [showKey, setShowKey] = useState(false);

  const activeEngine =
    SEARCH_ENGINES.find((item) => item.id === webSearchProvider) ?? SEARCH_ENGINES[0]!;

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

      {/* Engine Credentials / Base URL */}
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GlobeIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">{activeEngine.name} 连接配置</h4>
          </div>
          {activeEngine.helpUrl && (
            <a
              href={activeEngine.helpUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              {activeEngine.helpLabel}
              <ExternalLinkIcon className="size-3" />
            </a>
          )}
        </div>

        {activeEngine.needsKey ? (
          <div className="space-y-1.5">
            <Label htmlFor="web-search-api-key">API 密钥</Label>
            <div className="relative">
              <Input
                id="web-search-api-key"
                type={showKey ? 'text' : 'password'}
                value={webSearchApiKey}
                placeholder={activeEngine.keyPlaceholder ?? '输入搜索服务 API Key'}
                autoComplete="off"
                spellCheck={false}
                className="pr-10 font-mono text-xs"
                onChange={(e) => setWebSearchApiKey(e.target.value)}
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
            <p className="text-[11px] text-muted-foreground">
              仅保存在本机客户端配置中，用于调用 {activeEngine.name} 官方检索接口。
            </p>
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

        {/* Max Results */}
        <div className="space-y-2 border-t pt-4">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-medium">单次返回结果数量</Label>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {webSearchMaxResults} 条
            </span>
          </div>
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
        </div>
      </section>

      {/* Webpage Reader Toggle */}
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
              自动将目标网页 HTML 清洗为结构化 Markdown 正文，供模型深度阅读文档与链接内容。
            </p>
          </div>
        </div>
        <Switch
          id="web-fetch-switch"
          aria-label="启用网页正文阅读器"
          checked={webFetchEnabled}
          onCheckedChange={setWebFetchEnabled}
        />
      </section>
    </div>
  );
}
