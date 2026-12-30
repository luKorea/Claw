import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  LayersIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  SaveIcon,
  Trash2Icon,
} from 'lucide-react';

import {
  listMcpPrompts,
  listMcpResources,
  readMcpResource,
} from '@/lib/mcp';
import { cn } from '@/lib/utils';
import type {
  McpPrompt,
  McpResource,
  McpServer,
  McpServerInput,
  McpTransport,
} from '@/types/mcp';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';

import {
  McpCapabilitiesSection,
  type McpResourcePreview,
} from './McpCapabilitiesSection';
import {
  TRANSPORT_SHORT_LABELS,
  buildInputFromForm,
  formsEqual,
  getStatusSummaryText,
  serverInitial,
  statusDotClass,
  structuredFormFromServer,
  type SchemaTab,
  type StructuredFormState,
} from './shared';

export interface McpServerDetailProps {
  server: McpServer;
  saving: boolean;
  testing: boolean;
  onEditJson: (server: McpServer) => void;
  onSaveInline: (id: string, input: McpServerInput) => Promise<void>;
  onTest: (id: string) => Promise<void>;
  onRefresh: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Detail pane for a selected MCP server providing inline transport configuration,
 * dirty-state tracking, connection testing, capability inspection, and deletion.
 */
export function McpServerDetail({
  server,
  saving,
  testing,
  onEditJson,
  onSaveInline,
  onTest,
  onRefresh,
  onDelete,
  onDirtyChange,
}: McpServerDetailProps) {
  const initialForm = useMemo(() => structuredFormFromServer(server), [server]);
  const [form, setForm] = useState<StructuredFormState>(() => initialForm);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [inlineSaved, setInlineSaved] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [showErrorOutput, setShowErrorOutput] = useState(false);
  const [schemaTab, setSchemaTab] = useState<SchemaTab>('tools');
  const [resources, setResources] = useState<McpResource[]>([]);
  const [prompts, setPrompts] = useState<McpPrompt[]>([]);
  const [loadingCapabilities, setLoadingCapabilities] = useState(false);
  const [resourcePreview, setResourcePreview] = useState<McpResourcePreview | null>(null);

  useEffect(() => {
    setForm(initialForm);
    setInlineError(null);
    setInlineSaved(false);
    setShowErrorOutput(false);
    setResourcePreview(null);
  }, [initialForm]);

  const isDirty = useMemo(() => !formsEqual(form, initialForm), [form, initialForm]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => {
      onDirtyChange?.(false);
    };
  }, [isDirty, onDirtyChange]);

  const isReady = server.status.phase === 'ready';
  const isFailed = server.status.phase === 'failed';

  const loadCapabilities = useCallback(async () => {
    setLoadingCapabilities(true);
    try {
      const [resList, promptList] = await Promise.all([
        listMcpResources(server.id).catch(() => []),
        listMcpPrompts(server.id).catch(() => []),
      ]);
      setResources(Array.isArray(resList) ? resList : []);
      setPrompts(Array.isArray(promptList) ? promptList : []);
    } finally {
      setLoadingCapabilities(false);
    }
  }, [server.id]);

  useEffect(() => {
    if (!isReady) {
      setResources([]);
      setPrompts([]);
      return;
    }
    void loadCapabilities();
  }, [isReady, loadCapabilities]);

  const handleSaveInline = async () => {
    setInlineError(null);
    setInlineSaved(false);
    const { input, error } = buildInputFromForm(form);
    if (error || !input) {
      setInlineError(error ?? '配置无效');
      return;
    }
    try {
      await onSaveInline(server.id, input);
      setInlineSaved(true);
    } catch (err) {
      setInlineError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestAndRefresh = async () => {
    await onTest(server.id);
    if (server.status.phase === 'ready') {
      await loadCapabilities();
    }
  };

  const handleInspectResource = async (res: McpResource) => {
    try {
      const content = await readMcpResource(server.id, res.uri);
      setResourcePreview({ uri: content.uri, text: content.text });
    } catch (err) {
      setResourcePreview({
        uri: res.uri,
        text: `读取失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Detail Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="relative flex size-10 shrink-0 items-center justify-center rounded-xl border bg-muted/60 text-sm font-bold">
            {serverInitial(server.name)}
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-background',
                statusDotClass(server.status),
              )}
            />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="whitespace-nowrap text-sm font-semibold">
                服务器配置 · {TRANSPORT_SHORT_LABELS[server.transport]}
              </h4>
              {!server.enabled && (
                <Badge variant="outline" className="shrink-0 whitespace-nowrap text-[10px]">
                  已禁用
                </Badge>
              )}
              {server.status.serverName && (
                <span className="truncate text-xs text-muted-foreground">
                  {server.status.serverName}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              {isFailed ? (
                <button
                  type="button"
                  onClick={() => setShowErrorOutput((prev) => !prev)}
                  className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-destructive hover:underline"
                >
                  <span>
                    连接异常 · {showErrorOutput ? '收起错误输出' : '展开错误输出'}
                  </span>
                  {showErrorOutput ? (
                    <ChevronUpIcon className="size-3" />
                  ) : (
                    <ChevronDownIcon className="size-3" />
                  )}
                </button>
              ) : (
                <span className="whitespace-nowrap text-xs text-muted-foreground">
                  <span>{getStatusSummaryText(server.status)}</span>
                </span>
              )}

              {isReady && (
                <button
                  type="button"
                  onClick={() => setSchemaTab('all')}
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary tabular-nums"
                >
                  <LayersIcon className="size-2.5" />
                  <span>
                    {resources.length} 资源 · {prompts.length} 提示词
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="default"
            size="sm"
            aria-label={`测试 ${server.name}`}
            className="shrink-0 whitespace-nowrap"
            disabled={testing}
            onClick={() => void handleTestAndRefresh()}
          >
            {testing ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
            测试连接 & 刷新
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={`刷新 ${server.name}`}
            disabled={testing}
            onClick={() => void onRefresh(server.id)}
          >
            {testing ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={`编辑 ${server.name}`}
            onClick={() => onEditJson(server)}
          >
            <PencilIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`删除 ${server.name}`}
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setConfirmDeleteOpen(true)}
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      </div>

      {showErrorOutput && server.status.errorMessage && (
        <div
          role="alert"
          className="claw-panel-enter rounded-lg border border-destructive/35 bg-destructive/10 px-3.5 py-2.5 font-mono text-xs text-destructive"
        >
          {server.status.errorMessage}
        </div>
      )}

      {/* Server Config Form Card */}
      <section
        className={cn(
          'space-y-3.5 rounded-xl border bg-card p-4 shadow-2xs transition-colors',
          isDirty && 'border-amber-500/45',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="whitespace-nowrap text-xs font-semibold text-foreground">
              传输与连接参数
            </span>
            {isDirty && (
              <Badge
                variant="outline"
                data-testid="mcp-dirty-badge"
                className="border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
              >
                未保存
              </Badge>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1 rounded-lg border bg-surface-subtle p-0.5">
            {(['local-command', 'streamable-http', 'sse'] as McpTransport[]).map(
              (transport) => (
                <button
                  key={transport}
                  type="button"
                  onClick={() => {
                    setForm((prev) => ({ ...prev, transport }));
                    setInlineSaved(false);
                  }}
                  className={cn(
                    'claw-press whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
                    form.transport === transport
                      ? 'bg-background text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {TRANSPORT_SHORT_LABELS[transport]}
                </button>
              ),
            )}
          </div>
        </div>

        {isDirty && (
          <div
            role="status"
            data-testid="mcp-unsaved-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
          >
            <span>当前连接参数有未保存修改，切走服务器将丢失。</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                setForm(initialForm);
                setInlineError(null);
              }}
            >
              还原
            </Button>
          </div>
        )}

        <div className="grid gap-3 @[460px]:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <Label htmlFor="mcp-detail-name" className="whitespace-nowrap text-xs text-muted-foreground">
              名称
            </Label>
            <Input
              id="mcp-detail-name"
              value={form.name}
              className="h-8 text-xs"
              onChange={(e) => {
                setForm((prev) => ({ ...prev, name: e.target.value }));
                setInlineSaved(false);
              }}
            />
          </div>

          <div className="min-w-0 space-y-1">
            <Label htmlFor="mcp-detail-timeout" className="whitespace-nowrap text-xs text-muted-foreground">
              超时时间（秒）
            </Label>
            <Input
              id="mcp-detail-timeout"
              type="number"
              min={1}
              value={form.timeoutSecsText}
              className="h-8 font-mono text-xs tabular-nums"
              onChange={(e) => {
                setForm((prev) => ({ ...prev, timeoutSecsText: e.target.value }));
                setInlineSaved(false);
              }}
            />
          </div>

          {form.transport === 'local-command' ? (
            <>
              <div className="min-w-0 space-y-1">
                <Label htmlFor="mcp-detail-cmd" className="whitespace-nowrap text-xs text-muted-foreground">
                  启动命令
                </Label>
                <Input
                  id="mcp-detail-cmd"
                  value={form.command}
                  placeholder="npx / uvx / node"
                  className="h-8 font-mono text-xs"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, command: e.target.value }));
                    setInlineSaved(false);
                  }}
                />
              </div>
              <div className="min-w-0 space-y-1">
                <Label htmlFor="mcp-detail-args" className="whitespace-nowrap text-xs text-muted-foreground">
                  命令参数（空格分隔）
                </Label>
                <Input
                  id="mcp-detail-args"
                  value={form.argsText}
                  placeholder="-y @modelcontextprotocol/server-filesystem"
                  className="h-8 font-mono text-xs"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, argsText: e.target.value }));
                    setInlineSaved(false);
                  }}
                />
              </div>
              <div className="min-w-0 space-y-1 @[460px]:col-span-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <Label htmlFor="mcp-detail-env" className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                    环境变量
                  </Label>
                  <span className="whitespace-nowrap text-[11px] text-muted-foreground/80">
                    每行 KEY=VALUE，留空保持原密文
                  </span>
                </div>
                <Textarea
                  id="mcp-detail-env"
                  value={form.envText}
                  spellCheck={false}
                  className="min-h-16 font-mono text-xs"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, envText: e.target.value }));
                    setInlineSaved(false);
                  }}
                />
              </div>
            </>
          ) : (
            <>
              <div className="min-w-0 space-y-1 @[460px]:col-span-2">
                <Label htmlFor="mcp-detail-url" className="whitespace-nowrap text-xs text-muted-foreground">
                  远程端点 URL
                </Label>
                <Input
                  id="mcp-detail-url"
                  value={form.url}
                  placeholder="https://mcp.example.com/mcp"
                  className="h-8 font-mono text-xs"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, url: e.target.value }));
                    setInlineSaved(false);
                  }}
                />
              </div>
              <div className="min-w-0 space-y-1 @[460px]:col-span-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <Label htmlFor="mcp-detail-headers" className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
                    HTTP 请求头
                  </Label>
                  <span className="whitespace-nowrap text-[11px] text-muted-foreground/80">
                    每行 Header-Name: Value，留空保持原密文
                  </span>
                </div>
                <Textarea
                  id="mcp-detail-headers"
                  value={form.headersText}
                  spellCheck={false}
                  className="min-h-16 font-mono text-xs"
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, headersText: e.target.value }));
                    setInlineSaved(false);
                  }}
                />
              </div>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="min-w-0 flex-1 text-xs">
            {inlineError ? (
              <span className="text-destructive">{inlineError}</span>
            ) : inlineSaved ? (
              <span className="text-emerald-700 dark:text-emerald-400">
                配置已保存，点击「测试连接 & 刷新」重新发现工具。
              </span>
            ) : (
              <span className="text-muted-foreground">
                敏感环境变量与请求头不会明文回显。
              </span>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            variant={isDirty ? 'default' : 'outline'}
            className="shrink-0 whitespace-nowrap"
            disabled={saving}
            onClick={() => void handleSaveInline()}
          >
            {saving ? <Spinner size="sm" /> : <SaveIcon className="size-3.5" />}
            保存修改
          </Button>
        </div>
      </section>

      <McpCapabilitiesSection
        tools={server.tools}
        resources={resources}
        prompts={prompts}
        loadingCapabilities={loadingCapabilities}
        schemaTab={schemaTab}
        resourcePreview={resourcePreview}
        onSchemaTabChange={setSchemaTab}
        onInspectResource={(res) => void handleInspectResource(res)}
        onCloseResourcePreview={() => setResourcePreview(null)}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        title={`删除 MCP Server「${server.name}」`}
        description="会删除本机保存的启动配置和已发现的工具列表。"
        confirmText="删除"
        destructive
        onConfirm={() => onDelete(server.id)}
      />
    </div>
  );
}
