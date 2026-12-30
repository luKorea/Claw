import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  GlobeIcon,
  ListIcon,
  PackagePlusIcon,
  PlusIcon,
  TerminalIcon,
  XIcon,
} from 'lucide-react';

import { useMcpServers } from '@/hooks/useMcpServers';
import { parseMcpConfigJson, stringifyMcpConfigJson } from '@/lib/mcp-config-json';
import { cn } from '@/lib/utils';
import type {
  McpCatalogEntry,
  McpServer,
  McpServerInput,
} from '@/types/mcp';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Switch } from '@/components/ui/switch';

import { McpCatalogDialog } from './mcp/McpCatalogDialog';
import { McpEditorDialog } from './mcp/McpEditorDialog';
import { McpServerDetail } from './mcp/McpServerDetail';
import {
  TRANSPORT_SHORT_LABELS,
  serverJsonKey,
  statusDotClass,
  type DialogMode,
} from './mcp/shared';

/**
 * Master-detail MCP server management tab supporting local stdio, Streamable HTTP,
 * and SSE servers with JSON/form editing, curated template installation, and capability inspection.
 */
export function McpServersTab() {
  const {
    servers,
    loading,
    saving,
    testingIds,
    error,
    createServer,
    updateServer,
    testServer,
    refreshServer,
    setServerEnabled,
    deleteServer,
  } = useMcpServers();

  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [detailDirty, setDetailDirty] = useState(false);
  const [pendingServerId, setPendingServerId] = useState<string | null>(null);
  const [narrowListOpen, setNarrowListOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [dialogMode, setDialogMode] = useState<DialogMode | null>(null);
  const [jsonText, setJsonText] = useState('');
  const [jsonMessage, setJsonMessage] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);

  const requestSelectServer = useCallback(
    (nextId: string) => {
      if (nextId === selectedServerId) {
        setNarrowListOpen(false);
        return;
      }
      if (detailDirty) {
        setPendingServerId(nextId);
        return;
      }
      setSelectedServerId(nextId);
      setNarrowListOpen(false);
    },
    [detailDirty, selectedServerId],
  );

  useEffect(() => {
    if (servers.length === 0) {
      setSelectedServerId(null);
      return;
    }
    if (!selectedServerId || !servers.some((s) => s.id === selectedServerId)) {
      setSelectedServerId(servers[0]!.id);
    }
  }, [selectedServerId, servers]);

  const selectedServer = useMemo(
    () => servers.find((s) => s.id === selectedServerId) ?? servers[0] ?? null,
    [selectedServerId, servers],
  );

  const openAddDialog = () => {
    setDialogMode({ kind: 'add', initialTab: 'form' });
    setJsonText(stringifyMcpConfigJson(servers));
    setJsonError(null);
    setJsonMessage(null);
  };

  const openAddJsonDialog = () => {
    setDialogMode({ kind: 'add', initialTab: 'json' });
    setJsonText(stringifyMcpConfigJson(servers));
    setJsonError(null);
    setJsonMessage(null);
  };

  const openAddRemoteDialog = () => {
    setDialogMode({
      kind: 'add',
      initialTab: 'form',
      initialTransport: 'streamable-http',
    });
    setJsonText(stringifyMcpConfigJson(servers));
    setJsonError(null);
    setJsonMessage(null);
  };

  const openEditDialog = (server: McpServer) => {
    setDialogMode({ kind: 'edit', server, initialTab: 'json' });
    setJsonText(stringifyMcpConfigJson(servers));
    setJsonError(null);
    setJsonMessage(null);
  };

  const closeDialog = (open: boolean) => {
    if (!open) {
      setDialogMode(null);
      setJsonError(null);
      setJsonMessage(null);
    }
  };

  const applyInputs = async (inputs: McpServerInput[]) => {
    const serversByName = new Map(servers.map((server) => [server.name, server]));
    let createdCount = 0;
    let updatedCount = 0;
    let lastId: string | null = null;

    for (const input of inputs) {
      const existing = serversByName.get(serverJsonKey(input));
      if (existing) {
        const updated = await updateServer({ id: existing.id, ...input });
        serversByName.delete(existing.name);
        serversByName.set(updated.name, updated);
        updatedCount += 1;
        lastId = updated.id;
      } else {
        const created = await createServer(input);
        serversByName.set(created.name, created);
        createdCount += 1;
        lastId = created.id;
      }
    }

    if (lastId) setSelectedServerId(lastId);
    return { createdCount, updatedCount };
  };

  const saveJsonDialog = async () => {
    setJsonError(null);
    setJsonMessage(null);
    setActionError(null);
    try {
      const inputs = parseMcpConfigJson(jsonText);
      if (dialogMode?.kind === 'edit') {
        const target = inputs.find(
          (input) => serverJsonKey(input) === dialogMode.server.name,
        );
        if (!target) {
          setJsonError(`JSON 中缺少当前 MCP Server「${dialogMode.server.name}」`);
          return;
        }
        await updateServer({ id: dialogMode.server.id, ...target });
        setJsonMessage('已更新 MCP Server');
        setDialogMode(null);
        return;
      }

      const { createdCount, updatedCount } = await applyInputs(inputs);
      setJsonMessage(
        `已应用 ${inputs.length} 个 MCP Server（新增 ${createdCount}，更新 ${updatedCount}）`,
      );
      setDialogMode(null);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveFormDialog = async (input: McpServerInput) => {
    setActionError(null);
    if (dialogMode?.kind === 'edit') {
      await updateServer({ id: dialogMode.server.id, ...input });
      setJsonMessage(`已更新 MCP Server「${input.name}」`);
    } else {
      const created = await createServer(input);
      setSelectedServerId(created.id);
      setJsonMessage(`已添加 MCP Server「${input.name}」`);
    }
    setDialogMode(null);
  };

  const handleSaveInline = async (id: string, input: McpServerInput) => {
    setActionError(null);
    await updateServer({ id, ...input });
  };

  const handleInstallCatalogEntry = async (entry: McpCatalogEntry) => {
    setActionError(null);
    const input: McpServerInput = {
      name: entry.name,
      transport: entry.transport,
      command: entry.transport === 'local-command' ? (entry.command ?? '') : '',
      args: entry.transport === 'local-command' ? [...(entry.args ?? [])] : [],
      env: Object.fromEntries(entry.envHints.map((k) => [k, ''])),
      ...(entry.transport !== 'local-command' ? { url: entry.url ?? '' } : {}),
      enabled: true,
    };
    const created = await createServer(input);
    setSelectedServerId(created.id);
    setJsonMessage(`已从模板库添加「${entry.name}」`);
  };

  const runTest = async (id: string) => {
    try {
      await testServer(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const refreshTools = async (id: string) => {
    try {
      await refreshServer(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleEnabled = async (id: string, enabled: boolean) => {
    try {
      await setServerEnabled(id, enabled);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const removeServer = async (id: string) => {
    try {
      await deleteServer(id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  return (
    <div
      className="@container flex h-full min-h-0 flex-1 overflow-hidden"
      data-testid="mcp-master-detail"
    >
      <div className="relative grid h-full min-h-0 flex-1 grid-cols-1 overflow-hidden @[560px]:grid-cols-[192px_minmax(0,1fr)] @[760px]:grid-cols-[248px_minmax(0,1fr)]">
        {/* 窄屏遮罩 */}
        {narrowListOpen && (
          <button
            type="button"
            aria-label="关闭 MCP 服务列表"
            onClick={() => setNarrowListOpen(false)}
            className="absolute inset-0 z-20 bg-black/25 @[560px]:hidden"
          />
        )}

        {/* Left Column: Server List */}
        <aside
          className={cn(
            'flex min-h-0 flex-col border-r bg-surface-subtle/95 transition-transform duration-200 @[560px]:static @[560px]:z-auto @[560px]:w-auto @[560px]:translate-x-0 @[560px]:bg-surface-subtle/50',
            narrowListOpen
              ? 'absolute inset-y-0 left-0 z-30 w-64 translate-x-0 shadow-lg'
              : 'absolute inset-y-0 left-0 z-30 w-64 -translate-x-full @[560px]:translate-x-0',
          )}
        >
          <div className="space-y-2 border-b p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="whitespace-nowrap text-xs font-semibold text-foreground">
                已安装 MCP 服务
              </h3>
              <div className="flex items-center gap-1">
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {servers.length}
                </span>
                {narrowListOpen && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="收起 MCP 服务列表"
                    className="size-6 @[560px]:hidden"
                    onClick={() => setNarrowListOpen(false)}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 flex-1 whitespace-nowrap px-2 text-[11px]"
                onClick={() => {
                  setNarrowListOpen(false);
                  openAddRemoteDialog();
                }}
              >
                <GlobeIcon className="size-3" />
                添加远程 MCP
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 flex-1 whitespace-nowrap px-2 text-[11px]"
                onClick={() => {
                  setNarrowListOpen(false);
                  setCatalogOpen(true);
                }}
              >
                <PackagePlusIcon className="size-3" />
                从精选模板库一键添加
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loading ? (
              <div className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
                <TerminalIcon className="size-3.5" />
                正在加载 MCP 服务…
              </div>
            ) : servers.length === 0 ? (
              <div className="px-2 py-8 text-center text-xs text-muted-foreground">
                暂无 MCP 服务，点击下方添加或从模板库一键安装。
              </div>
            ) : (
              servers.map((server) => {
                const selected = selectedServer?.id === server.id;
                return (
                  <div
                    key={server.id}
                    className={cn(
                      'relative flex items-center gap-1.5 rounded-lg pr-2 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
                      selected
                        ? 'bg-primary/10 text-foreground shadow-2xs ring-1 ring-primary/20 dark:bg-primary/20'
                        : 'hover:bg-muted/70',
                    )}
                  >
                    {selected && (
                      <span
                        aria-hidden="true"
                        className="absolute top-1.5 bottom-1.5 left-0.5 w-0.5 rounded-full bg-primary"
                      />
                    )}
                    <button
                      type="button"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => requestSelectServer(server.id)}
                      className="claw-press flex min-w-0 flex-1 items-center gap-2 rounded-lg py-2 pl-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          statusDotClass(server.status),
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium">{server.name}</span>
                          <Badge
                            variant="outline"
                            className="shrink-0 whitespace-nowrap px-1 py-0 font-mono text-[9px]"
                          >
                            {TRANSPORT_SHORT_LABELS[server.transport]}
                          </Badge>
                        </div>
                      </div>
                    </button>
                    <div className="shrink-0">
                      <Switch
                        aria-label={`启用 ${server.name}`}
                        checked={server.enabled}
                        onCheckedChange={(enabled) => void toggleEnabled(server.id, enabled)}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom Pinned New MCP Server Button */}
          <div className="border-t bg-background/80 p-2">
            <button
              type="button"
              onClick={() => {
                setNarrowListOpen(false);
                openAddDialog();
              }}
              className="claw-press flex w-full items-center gap-2.5 rounded-lg border border-dashed px-2.5 py-2 text-left transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-primary/40 hover:bg-muted/50"
            >
              <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <PlusIcon className="size-4" />
              </div>
              <div className="min-w-0">
                <div className="whitespace-nowrap text-xs font-medium text-foreground">
                  新建 MCP 服务
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  通过 JSON 或表单添加自定义服务
                </div>
              </div>
            </button>
          </div>
        </aside>

        {/* Right Column: Selected MCP Server Detail */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b bg-surface-subtle/40 px-4 @[560px]:hidden">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => setNarrowListOpen(true)}
            >
              <ListIcon className="size-3.5" />
              {selectedServer ? `MCP 服务：${selectedServer.name}` : 'MCP 服务列表'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={openAddDialog}
            >
              <PlusIcon className="size-3.5" />
              新建
            </Button>
          </div>

          <div
            className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 @[560px]:px-6 @[560px]:py-5"
            data-testid="settings-content-scroll"
          >
            {(actionError || error) && (
              <div className="claw-panel-enter mx-auto mb-4 max-w-3xl rounded-lg border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {actionError ?? error}
              </div>
            )}
            {jsonMessage && (
              <div className="claw-panel-enter mx-auto mb-4 max-w-3xl rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                {jsonMessage}
              </div>
            )}

            {selectedServer ? (
              <div key={selectedServer.id} className="claw-panel-enter">
                <McpServerDetail
                  server={selectedServer}
                  saving={saving}
                  testing={testingIds.includes(selectedServer.id)}
                  onEditJson={openEditDialog}
                  onSaveInline={handleSaveInline}
                  onTest={runTest}
                  onRefresh={refreshTools}
                  onDelete={removeServer}
                  onDirtyChange={setDetailDirty}
                />
              </div>
            ) : (
              <div
                key="mcp-empty"
                className="claw-panel-enter flex h-full flex-col items-center justify-center gap-3 text-center"
              >
                <div className="flex size-12 items-center justify-center rounded-2xl border bg-muted/50 text-muted-foreground">
                  <TerminalIcon className="size-6" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold">尚未配置 MCP 服务器</h4>
                  <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                    接入本地 Stdio 或远程 Streamable HTTP / SSE MCP 服务器，为模型扩展实时文档检索、数据库查询与外部工作流工具。
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" onClick={() => setCatalogOpen(true)}>
                    <PackagePlusIcon className="size-3.5" />
                    浏览精选模板库
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={openAddJsonDialog}>
                    <PlusIcon className="size-3.5" />
                    JSON 导入
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>

        <McpEditorDialog
          mode={dialogMode}
          existingServerNames={servers.map((s) => s.name)}
          jsonText={jsonText}
          saving={saving}
          error={jsonError}
          message={jsonMessage}
          onJsonTextChange={(value) => {
            setJsonText(value);
            setJsonError(null);
            setJsonMessage(null);
          }}
          onOpenChange={closeDialog}
          onSaveJson={() => void saveJsonDialog()}
          onSaveForm={saveFormDialog}
        />

        <McpCatalogDialog
          open={catalogOpen}
          servers={servers}
          onOpenChange={setCatalogOpen}
          onInstall={handleInstallCatalogEntry}
        />

        <ConfirmDialog
          open={pendingServerId !== null}
          onOpenChange={(open) => {
            if (!open) setPendingServerId(null);
          }}
          title="存在未保存的 MCP 配置修改"
          description="当前 MCP 服务器的连接参数尚未保存，切换将丢失未保存的更改，确定继续吗？"
          confirmText="放弃修改并切换"
          cancelText="留在此页"
          destructive
          onConfirm={() => {
            if (pendingServerId) {
              setDetailDirty(false);
              setSelectedServerId(pendingServerId);
              setPendingServerId(null);
              setNarrowListOpen(false);
            }
          }}
        />
      </div>
    </div>
  );
}
