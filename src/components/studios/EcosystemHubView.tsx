import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  PackageIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
  Trash2Icon,
} from 'lucide-react';

import { buildClawCliSnippet } from '@/lib/v4/ecosystem';
import type {
  DaemonScope,
  EcosystemCatalogItem,
  EcosystemSourceKind,
  RemoteMcpPreset,
  RemoteMcpTransport,
} from '@/lib/v4/types';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useEcosystemStore } from '@/stores/v4Workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type EcosystemTab = 'mcp' | 'marketplace' | 'daemon';
type CliCommandKind = 'health' | 'status' | 'missions' | 'run';

const ALL_DAEMON_SCOPES: readonly DaemonScope[] = [
  'read',
  'chat',
  'mission',
  'admin',
];

function getRiskBadgeClass(level: 'low' | 'medium' | 'high'): string {
  if (level === 'high') {
    return 'border-rose-500/40 bg-rose-500/12 text-rose-700 dark:text-rose-300';
  }
  if (level === 'medium') {
    return 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300';
  }
  return 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
}

/**
 * Pillar 3: Remote MCP 2025 + Decentralized GitHub Marketplace + Local 127.0.0.1 Daemon & CLI
 */
export function EcosystemHubView() {
  const { t } = useI18n();

  const loading = useEcosystemStore((s) => s.loading);
  const error = useEcosystemStore((s) => s.error);
  const presets = useEcosystemStore((s) => s.presets);
  const oauthStatuses = useEcosystemStore((s) => s.oauthStatuses);
  const discoveredTools = useEcosystemStore((s) => s.discoveredTools);
  const lastConnectResult = useEcosystemStore((s) => s.lastConnectResult);
  const sources = useEcosystemStore((s) => s.sources);
  const catalog = useEcosystemStore((s) => s.catalog);
  const installedItemIds = useEcosystemStore((s) => s.installedItemIds);
  const daemonStatus = useEcosystemStore((s) => s.daemonStatus);
  const daemonTokens = useEcosystemStore((s) => s.daemonTokens);
  const lastCreatedToken = useEcosystemStore((s) => s.lastCreatedToken);

  const hydrate = useEcosystemStore((s) => s.hydrate);
  const testRemoteMcp = useEcosystemStore((s) => s.testRemoteMcp);
  const loadRemoteMcpTools = useEcosystemStore((s) => s.loadRemoteMcpTools);
  const startOAuth = useEcosystemStore((s) => s.startOAuth);
  const revokeOAuth = useEcosystemStore((s) => s.revokeOAuth);
  const upsertSource = useEcosystemStore((s) => s.upsertSource);
  const removeSource = useEcosystemStore((s) => s.removeSource);
  const refreshCatalog = useEcosystemStore((s) => s.refreshCatalog);
  const markCatalogItemInstalled = useEcosystemStore(
    (s) => s.markCatalogItemInstalled,
  );
  const startDaemon = useEcosystemStore((s) => s.startDaemon);
  const stopDaemon = useEcosystemStore((s) => s.stopDaemon);
  const createDaemonToken = useEcosystemStore((s) => s.createDaemonToken);
  const revokeDaemonToken = useEcosystemStore((s) => s.revokeDaemonToken);
  const clearLastCreatedToken = useEcosystemStore(
    (s) => s.clearLastCreatedToken,
  );

  const [activeTab, setActiveTab] = useState<EcosystemTab>('mcp');

  // Tab 1: Custom Remote MCP 2025 form
  const [customMcpUrl, setCustomMcpUrl] = useState(
    'https://mcp.context7.com/mcp',
  );
  const [customMcpTransport, setCustomMcpTransport] =
    useState<RemoteMcpTransport>('streamable_http');
  const [customMcpBearer, setCustomMcpBearer] = useState('');

  // Tab 2: Marketplace filters + Security Diff modal + Source form
  const [marketFilter, setMarketFilter] = useState<'all' | EcosystemSourceKind>(
    'all',
  );
  const [marketSearch, setMarketSearch] = useState('');
  const [previewItem, setPreviewItem] = useState<EcosystemCatalogItem | null>(
    null,
  );
  const [newSourceName, setNewSourceName] = useState('');
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [newSourceKind, setNewSourceKind] =
    useState<EcosystemSourceKind>('skill');

  // Tab 3: Daemon & CLI
  const [daemonPortDraft, setDaemonPortDraft] = useState('18789');
  const [tokenNameDraft, setTokenNameDraft] = useState('');
  const [tokenScopes, setTokenScopes] = useState<DaemonScope[]>([
    'read',
    'mission',
  ]);
  const [cliCmd, setCliCmd] = useState<CliCommandKind>('status');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const filteredCatalog = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    return catalog.filter((item) => {
      if (marketFilter !== 'all' && item.kind !== marketFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [catalog, marketFilter, marketSearch]);

  const handleTestPreset = async (preset: RemoteMcpPreset) => {
    const config = {
      id: preset.id,
      name: preset.name,
      url: preset.url,
      transport: preset.transport,
    };
    await testRemoteMcp(config);
    await loadRemoteMcpTools(config);
  };

  const handleTestCustomMcp = async () => {
    const url = customMcpUrl.trim();
    if (!url) return;
    const config = {
      id: 'custom_remote_mcp',
      name: 'Custom Remote MCP',
      url,
      transport: customMcpTransport,
      bearerToken: customMcpBearer.trim() || undefined,
    };
    await testRemoteMcp(config);
    await loadRemoteMcpTools(config);
  };

  const handleConnectPresetOAuth = async (preset: RemoteMcpPreset) => {
    await startOAuth({
      serverId: preset.id,
      issuer: preset.oauthIssuer,
      authUrl: preset.oauthAuthUrl ?? `${preset.url}/oauth/authorize`,
      tokenUrl: preset.oauthTokenUrl ?? `${preset.url}/oauth/token`,
      clientId: `claw-desktop-${preset.id}`,
      scopes: preset.scopes ?? ['read'],
    });
  };

  const handleAddSource = async () => {
    const name = newSourceName.trim();
    const repoUrl = newSourceUrl.trim();
    if (!name || !repoUrl) return;
    await upsertSource({
      name,
      repoUrl,
      branch: 'main',
      kind: newSourceKind,
      enabled: true,
    });
    setNewSourceName('');
    setNewSourceUrl('');
    await refreshCatalog();
  };

  const handleToggleScope = (scope: DaemonScope) => {
    setTokenScopes((prev) =>
      prev.includes(scope)
        ? prev.filter((s) => s !== scope)
        : [...prev, scope],
    );
  };

  const handleCreateToken = async () => {
    const name = tokenNameDraft.trim() || 'CLI Automation Token';
    const scopes: DaemonScope[] =
      tokenScopes.length > 0 ? tokenScopes : ['read'];
    await createDaemonToken(name, scopes);
    setTokenNameDraft('');
  };

  const cliSnippet = useMemo(() => {
    const baseUrl = daemonStatus?.baseUrl ?? 'http://127.0.0.1:18789';
    const token = lastCreatedToken?.plaintextToken ?? '';
    return buildClawCliSnippet(baseUrl, token, cliCmd);
  }, [daemonStatus?.baseUrl, lastCreatedToken?.plaintextToken, cliCmd]);

  const handleCopy = async (key: string, text: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  const riskyLines = useMemo(() => {
    if (!previewItem) return new Set<number>();
    return new Set(previewItem.riskReport.findings.map((f) => f.line));
  }, [previewItem]);

  return (
    <div
      data-testid="ecosystem-hub-view"
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Header */}
      <header className="shrink-0 space-y-3 border-b border-border bg-background px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <PlugIcon className="size-4.5 text-primary" />
              <h1 className="text-base font-semibold">
                {t('ecosystem.title')}
              </h1>
              <Badge variant="secondary" className="text-[11px] tabular-nums">
                {presets.length} Presets
              </Badge>
              {daemonStatus?.running && (
                <Badge
                  variant="outline"
                  className="border-emerald-500/35 bg-emerald-500/12 font-mono text-[10.5px] text-emerald-700 dark:text-emerald-300"
                >
                  Daemon {daemonStatus.host}:{daemonStatus.port}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t('ecosystem.subtitle')}
            </p>
          </div>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void hydrate()}
            className="h-8 gap-1.5 text-xs"
          >
            <RefreshCwIcon
              className={cn('size-3.5', loading && 'animate-spin')}
            />
            刷新生态
          </Button>
        </div>

        {/* 3-Tab Switcher */}
        <div
          role="tablist"
          aria-label="开放生态中心分类"
          className="inline-flex shrink-0 rounded-lg border border-border bg-surface-subtle p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mcp'}
            data-testid="tab-eco-mcp"
            onClick={() => setActiveTab('mcp')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'mcp'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <PlugIcon className="size-3.5" />
            {t('ecosystem.tabMcp')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'marketplace'}
            data-testid="tab-eco-market"
            onClick={() => setActiveTab('marketplace')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'marketplace'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <PackageIcon className="size-3.5" />
            {t('ecosystem.tabMarket')} ({catalog.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'daemon'}
            data-testid="tab-eco-daemon"
            onClick={() => setActiveTab('daemon')}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'daemon'
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <TerminalIcon className="size-3.5" />
            {t('ecosystem.tabDaemon')}
          </button>
        </div>
      </header>

      {error && (
        <div className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {/* TAB 1: Remote MCP 2025 */}
        {activeTab === 'mcp' && (
          <div className="mx-auto max-w-6xl space-y-5">
            {/* Custom Streamable HTTP / SSE Endpoint Tester */}
            <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold">
                  自定义 Remote MCP 2025 端点连接测试（Streamable HTTP / SSE）
                </h2>
                {lastConnectResult && (
                  <Badge
                    data-testid="mcp-connect-result"
                    variant={lastConnectResult.ok ? 'secondary' : 'destructive'}
                    className="font-mono text-[10.5px]"
                  >
                    {lastConnectResult.ok
                      ? `✓ ${lastConnectResult.serverName} · ${lastConnectResult.toolCount} tools · ${lastConnectResult.latencyMs}ms`
                      : lastConnectResult.message}
                  </Badge>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="MCP 传输协议"
                  value={customMcpTransport}
                  onChange={(e) =>
                    setCustomMcpTransport(e.target.value as RemoteMcpTransport)
                  }
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  <option value="streamable_http">Streamable HTTP</option>
                  <option value="sse">Legacy SSE</option>
                </select>
                <Input
                  aria-label="远程 MCP URL"
                  value={customMcpUrl}
                  onChange={(e) => setCustomMcpUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp"
                  className="h-8 min-w-[220px] flex-1 font-mono text-xs"
                />
                <Input
                  aria-label="可选 Bearer Token"
                  type="password"
                  value={customMcpBearer}
                  onChange={(e) => setCustomMcpBearer(e.target.value)}
                  placeholder="Bearer Token（可选）"
                  className="h-8 w-44 font-mono text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  data-testid="mcp-custom-test-btn"
                  onClick={() => void handleTestCustomMcp()}
                  className="h-8 px-3 text-xs"
                >
                  {t('ecosystem.connectTest')}
                </Button>
              </div>
            </section>

            {/* 7 One-Click Presets */}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {presets.map((preset) => {
                const oauth = oauthStatuses[preset.id];
                const isAuthed = Boolean(oauth?.connected);
                const tools = discoveredTools[preset.id] ?? [];

                return (
                  <div
                    key={preset.id}
                    data-testid={`mcp-preset-${preset.id}`}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-2xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold">
                            {preset.name}
                          </h3>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Badge variant="secondary" className="text-[10px]">
                              {preset.category}
                            </Badge>
                            <Badge
                              variant="outline"
                              className="font-mono text-[10px]"
                            >
                              {preset.transport}
                            </Badge>
                            {preset.requiresOAuth ? (
                              <Badge
                                variant="outline"
                                className={cn(
                                  'text-[10px]',
                                  isAuthed
                                    ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                                )}
                              >
                                {isAuthed ? 'OAuth 已连接' : 'OAuth 2.1 PKCE'}
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="border-emerald-500/35 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-300"
                              >
                                免 OAuth
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </p>

                      <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                        {preset.url}
                      </div>

                      {tools.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {tools.map((tool) => (
                            <Badge
                              key={tool.name}
                              variant="secondary"
                              className="font-mono text-[10px]"
                            >
                              {tool.name}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/70 pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`mcp-test-${preset.id}`}
                        onClick={() => void handleTestPreset(preset)}
                        className="h-7 px-2.5 text-xs"
                      >
                        {t('ecosystem.connectTest')}
                      </Button>

                      {preset.requiresOAuth &&
                        (isAuthed ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid={`mcp-oauth-revoke-${preset.id}`}
                            onClick={() => void revokeOAuth(preset.id)}
                            className="h-7 border-rose-500/35 px-2.5 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                          >
                            {t('ecosystem.oauthRevoke')}
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            data-testid={`mcp-oauth-connect-${preset.id}`}
                            onClick={() => void handleConnectPresetOAuth(preset)}
                            className="h-7 px-2.5 text-xs"
                          >
                            {t('ecosystem.oauthConnect')}
                          </Button>
                        ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 2: Decentralized GitHub Marketplace */}
        {activeTab === 'marketplace' && (
          <div className="mx-auto max-w-6xl space-y-5">
            {/* GitHub Sources Strip */}
            <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold">
                  去中心化 GitHub 市场源（SKILL.md / Agent / Mission 模板）
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {sources.map((src) => (
                    <span
                      key={src.id}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-subtle px-2 py-0.5 text-[11px]"
                    >
                      <span>{src.name}</span>
                      <button
                        type="button"
                        aria-label={`移除源 ${src.name}`}
                        onClick={() => void removeSource(src.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="市场源名称"
                  value={newSourceName}
                  onChange={(e) => setNewSourceName(e.target.value)}
                  placeholder="仓库源名称（如 Team Skills）"
                  className="h-8 w-44 text-xs"
                />
                <Input
                  aria-label="GitHub 仓库 URL"
                  value={newSourceUrl}
                  onChange={(e) => setNewSourceUrl(e.target.value)}
                  placeholder="https://github.com/org/claw-skills"
                  className="h-8 min-w-[200px] flex-1 font-mono text-xs"
                />
                <select
                  aria-label="资产类型"
                  value={newSourceKind}
                  onChange={(e) =>
                    setNewSourceKind(e.target.value as EcosystemSourceKind)
                  }
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                >
                  <option value="skill">Skill</option>
                  <option value="agent">Agent</option>
                  <option value="template">Template</option>
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!newSourceName.trim() || !newSourceUrl.trim()}
                  onClick={() => void handleAddSource()}
                  className="h-8 gap-1 px-2.5 text-xs"
                >
                  <PlusIcon className="size-3.5" />
                  添加仓库源
                </Button>
              </div>
            </section>

            {/* Filter & Search */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-border bg-surface-subtle p-0.5">
                {(['all', 'skill', 'agent', 'template'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setMarketFilter(k)}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors',
                      marketFilter === k
                        ? 'bg-background text-foreground shadow-2xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {k}
                  </button>
                ))}
              </div>
              <Input
                aria-label="搜索市场技能与模板"
                value={marketSearch}
                onChange={(e) => setMarketSearch(e.target.value)}
                placeholder="搜索名称、描述或标签…"
                className="h-8 w-64 text-xs"
              />
            </div>

            {/* Catalog Items */}
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredCatalog.map((item) => {
                const isInstalled =
                  Boolean(item.installed) || installedItemIds.includes(item.id);
                return (
                  <div
                    key={item.id}
                    data-testid={`catalog-item-${item.id}`}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-2xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-semibold">
                            {item.name}
                          </h3>
                          <p className="text-[11px] text-muted-foreground">
                            by {item.author} · v{item.version}
                          </p>
                        </div>
                        <Badge
                          variant="outline"
                          className={cn(
                            'shrink-0 text-[10px] uppercase',
                            getRiskBadgeClass(item.riskReport.level),
                          )}
                        >
                          Risk: {item.riskReport.level}
                        </Badge>
                      </div>

                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {item.description}
                      </p>

                      <div className="flex flex-wrap gap-1">
                        <Badge variant="secondary" className="text-[10px]">
                          {item.kind}
                        </Badge>
                        {item.tags.map((tag) => (
                          <Badge
                            key={tag}
                            variant="outline"
                            className="text-[10px]"
                          >
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
                      <span className="text-[11px] text-muted-foreground">
                        {item.riskReport.findings.length === 0
                          ? '静态扫描无高危项'
                          : `${item.riskReport.findings.length} 项安全提示`}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant={isInstalled ? 'secondary' : 'default'}
                        data-testid={`catalog-preview-${item.id}`}
                        onClick={() => setPreviewItem(item)}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        {isInstalled ? (
                          <>
                            <CheckCircle2Icon className="size-3" />
                            已安装 / 复审
                          </>
                        ) : (
                          <>
                            <ShieldCheckIcon className="size-3" />
                            {t('ecosystem.securityPreview')}
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: Local 127.0.0.1 Daemon & CLI */}
        {activeTab === 'daemon' && (
          <div className="mx-auto max-w-5xl space-y-5">
            {/* Daemon Status Card */}
            <section
              data-testid="daemon-status-card"
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 shadow-2xs"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <TerminalIcon className="size-4.5 text-primary" />
                  <h2 className="text-sm font-semibold">
                    本机 HTTP/WS Daemon（严格绑定 127.0.0.1）
                  </h2>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10.5px]',
                      daemonStatus?.running
                        ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'border-border bg-muted text-muted-foreground',
                    )}
                  >
                    {daemonStatus?.running ? 'RUNNING' : 'STOPPED'}
                  </Badge>
                </div>
                <p className="font-mono text-xs text-muted-foreground">
                  {daemonStatus?.baseUrl ?? 'http://127.0.0.1:18789'} · 有效
                  Token：{daemonStatus?.activeTokens ?? 0} · 恒定时间 SHA-256
                  Bearer 鉴权
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Label htmlFor="daemon-port-input" className="text-xs">
                  端口
                </Label>
                <Input
                  id="daemon-port-input"
                  type="number"
                  min={1024}
                  max={65535}
                  value={daemonPortDraft}
                  onChange={(e) => setDaemonPortDraft(e.target.value)}
                  className="h-8 w-24 font-mono text-xs tabular-nums"
                />
                {daemonStatus?.running ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="daemon-stop-btn"
                    onClick={() => void stopDaemon()}
                    className="h-8 gap-1.5 border-rose-500/35 px-3 text-xs text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                  >
                    <SquareIcon className="size-3.5" />
                    {t('ecosystem.daemonStop')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    data-testid="daemon-start-btn"
                    onClick={() =>
                      void startDaemon(Number(daemonPortDraft) || 18789)
                    }
                    className="h-8 gap-1.5 px-3 text-xs"
                  >
                    <PlayIcon className="size-3.5" />
                    {t('ecosystem.daemonStart')}
                  </Button>
                )}
              </div>
            </section>

            {/* Scoped Bearer Token Generator */}
            <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-2xs">
              <div className="flex items-center gap-2">
                <KeyRoundIcon className="size-4 text-primary" />
                <h2 className="text-sm font-semibold">
                  Scoped Bearer Token 管理
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label="Token 名称"
                  value={tokenNameDraft}
                  onChange={(e) => setTokenNameDraft(e.target.value)}
                  placeholder="例如：CI Nightly Runner"
                  className="h-8 min-w-[180px] flex-1 text-xs"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {ALL_DAEMON_SCOPES.map((scope) => {
                    const checked = tokenScopes.includes(scope);
                    return (
                      <button
                        key={scope}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => handleToggleScope(scope)}
                        className={cn(
                          'rounded-md border px-2 py-1 font-mono text-[11px] transition-colors',
                          checked
                            ? 'border-primary/40 bg-primary/12 text-primary'
                            : 'border-border bg-surface-subtle text-muted-foreground',
                        )}
                      >
                        {scope}
                      </button>
                    );
                  })}
                </div>
                <Button
                  type="button"
                  size="sm"
                  data-testid="daemon-create-token-btn"
                  onClick={() => void handleCreateToken()}
                  className="h-8 gap-1.5 px-3 text-xs"
                >
                  <PlusIcon className="size-3.5" />
                  {t('ecosystem.createToken')}
                </Button>
              </div>

              {lastCreatedToken && (
                <div
                  data-testid="daemon-new-token-banner"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-emerald-800 dark:text-emerald-200">
                      一次性明文 Token（仅此时展示，请立即复制保存）：
                    </div>
                    <code className="block break-all font-mono text-[11px] text-foreground">
                      {lastCreatedToken.plaintextToken}
                    </code>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        void handleCopy(
                          'token',
                          lastCreatedToken.plaintextToken,
                        )
                      }
                      className="h-7 gap-1 px-2 text-xs"
                    >
                      {copiedKey === 'token' ? (
                        <CheckIcon className="size-3" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      复制
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={clearLastCreatedToken}
                      className="h-7 px-2 text-xs"
                    >
                      关闭
                    </Button>
                  </div>
                </div>
              )}

              {/* Token List */}
              <div className="space-y-1.5">
                {daemonTokens.map((tk) => (
                  <div
                    key={tk.id}
                    data-testid={`daemon-token-${tk.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-background px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {tk.name}
                      </span>
                      <code className="font-mono text-[10.5px] text-muted-foreground">
                        {tk.tokenPrefix}…
                      </code>
                      <div className="flex items-center gap-1">
                        {tk.scopes.map((sc) => (
                          <Badge
                            key={sc}
                            variant="secondary"
                            className="font-mono text-[9.5px]"
                          >
                            {sc}
                          </Badge>
                        ))}
                      </div>
                    </div>

                    {tk.revoked ? (
                      <Badge variant="outline" className="text-[10px]">
                        已吊销
                      </Badge>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void revokeDaemonToken(tk.id)}
                        className="h-7 px-2 text-xs text-rose-600 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400"
                      >
                        {t('ecosystem.revokeToken')}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>

            {/* claw CLI Snippet Copy */}
            <section className="space-y-2.5 rounded-xl border border-border bg-card p-4 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">
                  无头 CLI 快速接入（scripts/claw-cli.mjs）
                </h2>
                <div className="flex items-center gap-1.5">
                  {(['health', 'status', 'missions', 'run'] as const).map(
                    (cmd) => (
                      <button
                        key={cmd}
                        type="button"
                        onClick={() => setCliCmd(cmd)}
                        className={cn(
                          'rounded-md border px-2 py-0.5 font-mono text-[11px]',
                          cliCmd === cmd
                            ? 'border-primary/40 bg-primary/12 text-primary'
                            : 'border-border bg-surface-subtle text-muted-foreground',
                        )}
                      >
                        {cmd}
                      </button>
                    ),
                  )}
                </div>
              </div>

              <div className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background p-3">
                <pre
                  data-testid="claw-cli-snippet"
                  className="min-w-0 flex-1 overflow-x-auto font-mono text-[11px] leading-relaxed text-foreground"
                >
                  {cliSnippet}
                </pre>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="copy-cli-snippet-btn"
                  onClick={() => void handleCopy('cli', cliSnippet)}
                  className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                >
                  {copiedKey === 'cli' ? (
                    <CheckIcon className="size-3" />
                  ) : (
                    <CopyIcon className="size-3" />
                  )}
                  {t('ecosystem.copyCli')}
                </Button>
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Pre-Install Security Diff Preview Modal */}
      <Dialog
        open={Boolean(previewItem)}
        onOpenChange={(open) => !open && setPreviewItem(null)}
      >
        <DialogContent
          data-testid="ecosystem-security-diff-modal"
          className="flex max-h-[85vh] flex-col sm:max-w-2xl"
        >
          {previewItem && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-sm">
                  {previewItem.riskReport.level === 'high' ? (
                    <ShieldAlertIcon className="size-4 text-rose-600 dark:text-rose-400" />
                  ) : previewItem.riskReport.level === 'medium' ? (
                    <AlertTriangleIcon className="size-4 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <ShieldCheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" />
                  )}
                  <span>
                    {t('ecosystem.securityPreview')} · {previewItem.name}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {previewItem.path} · 风险评分 {previewItem.riskReport.score}
                  /100（等级：{previewItem.riskReport.level.toUpperCase()}）
                </DialogDescription>
              </DialogHeader>

              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-1">
                {previewItem.riskReport.findings.length > 0 ? (
                  <div className="space-y-1.5 rounded-lg border border-rose-500/35 bg-rose-500/8 p-3">
                    <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                      静态安全扫描命中 {previewItem.riskReport.findings.length}{' '}
                      条规则：
                    </div>
                    {previewItem.riskReport.findings.map((finding, idx) => (
                      <div
                        key={`${finding.rule}-${finding.line}-${idx}`}
                        className="text-[11px] text-foreground"
                      >
                        <Badge
                          variant="outline"
                          className={cn(
                            'mr-1.5 font-mono text-[9.5px] uppercase',
                            getRiskBadgeClass(finding.severity),
                          )}
                        >
                          L{finding.line} · {finding.rule}
                        </Badge>
                        <span>{finding.explanation}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                    静态审计通过：未检测到 Shell 管道执行、凭证窃取或提示词越狱模式。
                  </div>
                )}

                <div className="overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-[11px] leading-relaxed">
                  {previewItem.rawContent.split(/\r?\n/).map((line, i) => {
                    const lineNo = i + 1;
                    const flagged = riskyLines.has(lineNo);
                    return (
                      <div
                        key={lineNo}
                        className={cn(
                          'flex gap-3 px-1',
                          flagged &&
                            'bg-rose-500/15 text-rose-800 dark:text-rose-200',
                        )}
                      >
                        <span className="w-6 shrink-0 select-none text-right text-muted-foreground tabular-nums">
                          {lineNo}
                        </span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                          {line || ' '}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setPreviewItem(null)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="ecosystem-confirm-install-btn"
                  onClick={() => {
                    markCatalogItemInstalled(previewItem.id);
                    setPreviewItem(null);
                  }}
                >
                  {t('ecosystem.installSkill')}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
