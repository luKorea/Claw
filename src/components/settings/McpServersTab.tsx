import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  FileTextIcon,
  GlobeIcon,
  LayersIcon,
  ListIcon,
  MessageSquareTextIcon,
  PackagePlusIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  SearchIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from 'lucide-react';

import { useMcpServers } from '@/hooks/useMcpServers';
import {
  getMcpCatalog,
  listMcpPrompts,
  listMcpResources,
  readMcpResource,
} from '@/lib/mcp';
import { parseMcpConfigJson, stringifyMcpConfigJson } from '@/lib/mcp-config-json';
import { cn } from '@/lib/utils';
import type {
  McpCatalogEntry,
  McpPrompt,
  McpResource,
  McpServer,
  McpServerInput,
  McpServerStatus,
  McpTransport,
} from '@/types/mcp';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

type DialogMode =
  | { kind: 'add'; initialTab: 'json' | 'form'; initialTransport?: McpTransport }
  | { kind: 'edit'; server: McpServer; initialTab: 'json' | 'form' };

type SchemaTab = 'tools' | 'resources' | 'prompts' | 'all';

const TRANSPORT_LABELS: Record<McpTransport, string> = {
  'local-command': '本地命令 (stdio)',
  'streamable-http': 'Streamable HTTP',
  sse: 'SSE (Server-Sent Events)',
};

const TRANSPORT_SHORT_LABELS: Record<McpTransport, string> = {
  'local-command': 'STDIO',
  'streamable-http': 'HTTP',
  sse: 'SSE',
};

function renderStatusSummary(status: McpServerStatus) {
  if (status.phase === 'ready') {
    return (
      <span>
        {status.toolCount > 0 ? `${status.toolCount} 个工具已启用` : '暂无可用工具'}
      </span>
    );
  }
  if (status.phase === 'failed') {
    return <span>连接异常</span>;
  }
  return <span>未测试</span>;
}

function normalizeMcpBaseName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s*[(（][^)）]*[)）]\s*$/g, '')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

function normalizeMcpUrl(raw?: string): string {
  return (raw ?? '').trim().toLowerCase().replace(/\/+$/, '');
}

function extractMcpPackageToken(args?: readonly string[]): string | null {
  if (!args) return null;
  for (const raw of args) {
    const token = raw.trim().toLowerCase();
    if (!token || token.startsWith('-') || token.startsWith('/') || token.startsWith('.')) {
      continue;
    }
    if (
      token.startsWith('@') ||
      token.includes('mcp-server') ||
      token.includes('server-') ||
      token.endsWith('-mcp')
    ) {
      return token.replace(/@latest$/i, '');
    }
  }
  return null;
}

function isCatalogEntryInstalled(
  entry: McpCatalogEntry,
  servers: readonly McpServer[],
): boolean {
  const entryExact = entry.name.trim().toLowerCase();
  const entryNorm = normalizeMcpBaseName(entry.name);
  const entryUrl = normalizeMcpUrl(entry.url);
  const entryPkg =
    entry.transport === 'local-command' ? extractMcpPackageToken(entry.args) : null;
  const entryCmdSig =
    entry.transport === 'local-command' && entry.command
      ? [
          entry.command.trim().toLowerCase(),
          ...(entry.args ?? [])
            .map((a) => a.trim().toLowerCase())
            .filter((a) => a && !a.startsWith('-')),
        ].join(' ')
      : '';

  return servers.some((server) => {
    const serverExact = server.name.trim().toLowerCase();
    if (serverExact === entryExact) return true;

    const serverNorm = normalizeMcpBaseName(server.name);
    if (entryNorm && serverNorm === entryNorm) return true;
    if (
      entryNorm &&
      (serverExact.startsWith(`${entryNorm} (`) ||
        serverExact.startsWith(`${entryNorm}（`) ||
        serverExact.startsWith(`${entryNorm} -`))
    ) {
      return true;
    }

    if (entryUrl && entryUrl === normalizeMcpUrl(server.url)) {
      return true;
    }

    if (entry.transport === 'local-command' && server.transport === 'local-command') {
      const serverPkg = extractMcpPackageToken(server.args);
      if (entryPkg && serverPkg && entryPkg === serverPkg) {
        return true;
      }
      if (entryCmdSig) {
        const serverCmdSig = [
          server.command.trim().toLowerCase(),
          ...server.args
            .map((a) => a.trim().toLowerCase())
            .filter((a) => a && !a.startsWith('-')),
        ].join(' ');
        if (serverCmdSig === entryCmdSig) {
          return true;
        }
      }
    }

    return false;
  });
}

function statusDotClass(status: McpServerStatus): string {
  if (status.phase === 'ready') return 'bg-emerald-500';
  if (status.phase === 'failed') return 'bg-rose-500';
  return 'bg-muted-foreground/50';
}

function serverInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '+';
}

function serverJsonKey(input: McpServerInput): string {
  return input.name.trim();
}

function parseKeyValueLines(raw: string, separator: '=' | ':'): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(separator);
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

interface StructuredFormState {
  name: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  workingDirectory: string;
  envText: string;
  url: string;
  headersText: string;
  timeoutSecsText: string;
  enabled: boolean;
}

function defaultStructuredForm(transport: McpTransport = 'local-command'): StructuredFormState {
  return {
    name: '',
    transport,
    command: '',
    argsText: '',
    workingDirectory: '',
    envText: '',
    url: '',
    headersText: '',
    timeoutSecsText: '30',
    enabled: true,
  };
}

function structuredFormFromServer(server: McpServer): StructuredFormState {
  return {
    name: server.name,
    transport: server.transport,
    command: server.command,
    argsText: server.args.join(' '),
    workingDirectory: server.workingDirectory ?? '',
    envText: server.envKeys.map((k) => `${k}=`).join('\n'),
    url: server.url ?? '',
    headersText: (server.headerKeys ?? []).map((k) => `${k}: `).join('\n'),
    timeoutSecsText: server.timeoutSecs ? String(server.timeoutSecs) : '30',
    enabled: server.enabled,
  };
}

function structuredFormFromInput(input: McpServerInput): StructuredFormState {
  return {
    name: input.name,
    transport: input.transport,
    command: input.command,
    argsText: input.args.join(' '),
    workingDirectory: input.workingDirectory ?? '',
    envText: Object.entries(input.env ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
    url: input.url ?? '',
    headersText: Object.entries(input.headers ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n'),
    timeoutSecsText: input.timeoutSecs ? String(input.timeoutSecs) : '30',
    enabled: input.enabled,
  };
}

function formsEqual(a: StructuredFormState, b: StructuredFormState): boolean {
  return (
    a.name === b.name &&
    a.transport === b.transport &&
    a.command === b.command &&
    a.argsText === b.argsText &&
    a.workingDirectory === b.workingDirectory &&
    a.envText === b.envText &&
    a.url === b.url &&
    a.headersText === b.headersText &&
    a.timeoutSecsText === b.timeoutSecsText &&
    a.enabled === b.enabled
  );
}

function mergeFormIntoJsonText(
  currentJsonText: string,
  form: StructuredFormState,
  originalServerName?: string,
): string {
  let mcpServers: Record<string, Record<string, unknown>> = {};
  try {
    const parsed = JSON.parse(currentJsonText) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      'mcpServers' in parsed
    ) {
      const candidate = (parsed as { mcpServers?: unknown }).mcpServers;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        mcpServers = { ...(candidate as Record<string, Record<string, unknown>>) };
      }
    }
  } catch {
    mcpServers = {};
  }

  const trimmedName = form.name.trim();
  const hasDraft =
    Boolean(trimmedName) ||
    Boolean(form.command.trim()) ||
    Boolean(form.url.trim());
  if (!hasDraft) {
    return currentJsonText;
  }

  const targetKey = trimmedName || originalServerName || 'New MCP Server';
  if (originalServerName && originalServerName !== targetKey) {
    delete mcpServers[originalServerName];
  }

  const isRemote = form.transport === 'streamable-http' || form.transport === 'sse';
  const entry: Record<string, unknown> = isRemote
    ? {
        transport: form.transport,
        url: form.url.trim(),
      }
    : {
        command: form.command.trim(),
        args: form.argsText
          .trim()
          .split(/\s+/)
          .filter(Boolean),
      };

  if (!isRemote && form.workingDirectory.trim()) {
    entry.workingDirectory = form.workingDirectory.trim();
  }
  const envObj = parseKeyValueLines(form.envText, '=');
  if (!isRemote && Object.keys(envObj).length > 0) {
    entry.env = envObj;
  }
  const headersObj = parseKeyValueLines(form.headersText, ':');
  if (isRemote && Object.keys(headersObj).length > 0) {
    entry.headers = headersObj;
  }
  const timeoutNum = form.timeoutSecsText.trim()
    ? Number(form.timeoutSecsText.trim())
    : undefined;
  if (timeoutNum !== undefined && Number.isFinite(timeoutNum) && timeoutNum > 0) {
    entry.timeoutSecs = Math.floor(timeoutNum);
  }
  if (!form.enabled) {
    entry.disabled = true;
  }

  mcpServers[targetKey] = entry;
  return JSON.stringify({ mcpServers }, null, 2);
}

function buildInputFromForm(form: StructuredFormState): {
  input?: McpServerInput;
  error?: string;
} {
  const trimmedName = form.name.trim();
  if (!trimmedName) {
    return { error: 'MCP Server 名称不能为空' };
  }

  const timeoutNum = form.timeoutSecsText.trim()
    ? Number(form.timeoutSecsText.trim())
    : undefined;
  if (timeoutNum !== undefined && (!Number.isFinite(timeoutNum) || timeoutNum <= 0)) {
    return { error: '超时时间必须是正整数（秒）' };
  }

  const isRemote = form.transport === 'streamable-http' || form.transport === 'sse';
  const input: McpServerInput = {
    name: trimmedName,
    transport: form.transport,
    command: isRemote ? '' : form.command.trim(),
    args: isRemote
      ? []
      : form.argsText
          .trim()
          .split(/\s+/)
          .filter(Boolean),
    workingDirectory: isRemote ? undefined : form.workingDirectory.trim() || undefined,
    env: isRemote ? {} : parseKeyValueLines(form.envText, '='),
    ...(isRemote
      ? {
          url: form.url.trim(),
          headers: parseKeyValueLines(form.headersText, ':'),
        }
      : {}),
    ...(timeoutNum !== undefined ? { timeoutSecs: Math.floor(timeoutNum) } : {}),
    enabled: form.enabled,
  };

  return { input };
}

interface McpEditorDialogProps {
  mode: DialogMode | null;
  existingServerNames: readonly string[];
  jsonText: string;
  saving: boolean;
  error: string | null;
  message: string | null;
  onJsonTextChange: (value: string) => void;
  onOpenChange: (open: boolean) => void;
  onSaveJson: () => void;
  onSaveForm: (input: McpServerInput) => Promise<void>;
}

function McpEditorDialog({
  mode,
  existingServerNames,
  jsonText,
  saving,
  error,
  message,
  onJsonTextChange,
  onOpenChange,
  onSaveJson,
  onSaveForm,
}: McpEditorDialogProps) {
  const [activeTab, setActiveTab] = useState<'json' | 'form'>('form');
  const [form, setForm] = useState<StructuredFormState>(() => defaultStructuredForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!mode) {
      setActiveTab('form');
      setForm(defaultStructuredForm());
      setFormError(null);
      setSyncNotice(null);
      return;
    }
    setActiveTab(mode.initialTab);
    setFormError(null);
    setSyncNotice(null);
    if (mode.kind === 'edit') {
      setForm(structuredFormFromServer(mode.server));
    } else {
      setForm(defaultStructuredForm(mode.initialTransport ?? 'local-command'));
    }
  }, [mode]);

  const handleSwitchTab = (nextTab: 'json' | 'form') => {
    if (nextTab === activeTab) return;
    setFormError(null);
    setSyncNotice(null);

    if (activeTab === 'form' && nextTab === 'json') {
      const merged = mergeFormIntoJsonText(
        jsonText,
        form,
        mode?.kind === 'edit' ? mode.server.name : undefined,
      );
      if (merged !== jsonText) {
        onJsonTextChange(merged);
      }
      setActiveTab('json');
      return;
    }

    if (activeTab === 'json' && nextTab === 'form') {
      try {
        const inputs = parseMcpConfigJson(jsonText);
        let picked: McpServerInput | undefined;
        if (mode?.kind === 'edit') {
          picked =
            inputs.find((item) => item.name === mode.server.name) ??
            inputs.find((item) => item.name === form.name.trim()) ??
            (inputs.length === 1 ? inputs[0] : undefined);
        } else {
          const existingSet = new Set(existingServerNames);
          picked =
            inputs.find((item) => !existingSet.has(item.name)) ??
            inputs[inputs.length - 1];
        }
        if (picked) {
          setForm(structuredFormFromInput(picked));
        }
      } catch (err) {
        setSyncNotice(
          `当前 JSON 尚未完整，已保留表单内容（${err instanceof Error ? err.message : String(err)}）`,
        );
      }
      setActiveTab('form');
    }
  };

  const description =
    mode?.kind === 'edit'
      ? '支持在完整 MCP JSON 或可视化表单中双向同步编辑当前 MCP 服务（Stdio / Streamable HTTP / SSE）。'
      : '支持粘贴完整 MCP JSON 或通过可视化表单双向同步配置本地命令与远程 HTTP / SSE MCP 服务。';

  const handleSubmitForm = async () => {
    setFormError(null);
    const { input, error: validationErr } = buildInputFromForm(form);
    if (validationErr || !input) {
      setFormError(validationErr ?? '配置无效');
      return;
    }

    try {
      await onSaveForm(input);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Dialog open={Boolean(mode)} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {mode?.kind === 'edit'
              ? `编辑 MCP Server「${mode.server.name}」`
              : '新建 MCP 服务'}
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 items-center gap-1 self-start rounded-lg border bg-muted/30 p-0.5">
          <button
            type="button"
            onClick={() => handleSwitchTab('json')}
            className={cn(
              'claw-press rounded-md px-3 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
              activeTab === 'json'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            JSON 配置
          </button>
          <button
            type="button"
            onClick={() => handleSwitchTab('form')}
            className={cn(
              'claw-press rounded-md px-3 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)]',
              activeTab === 'form'
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            可视化表单 (Stdio / HTTP / SSE)
          </button>
        </div>

        {syncNotice && (
          <p className="shrink-0 rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300">
            {syncNotice}
          </p>
        )}

        {activeTab === 'json' ? (
          <div key="json" className="claw-panel-enter flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
            <div className="flex min-h-0 flex-1 flex-col space-y-1.5 overflow-y-auto px-1 pt-1 pr-1.5 pb-1">
              <Label htmlFor="mcp-json-dialog">MCP JSON</Label>
              <Textarea
                id="mcp-json-dialog"
                value={jsonText}
                spellCheck={false}
                className="min-h-60 flex-1 font-mono text-xs"
                onChange={(event) => onJsonTextChange(event.target.value)}
              />
            </div>
            {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}
            {message && <p className="shrink-0 text-xs text-emerald-700">{message}</p>}
            <DialogFooter className="shrink-0 border-t pt-3">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="button" onClick={onSaveJson} disabled={saving}>
                {saving && <Spinner size="sm" />}
                保存 JSON
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <div key="form" className="claw-panel-enter flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
            <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto px-1 pt-1 pr-1.5 pb-1 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="mcp-form-name">Server 名称</Label>
                <Input
                  id="mcp-form-name"
                  value={form.name}
                  placeholder="例如：Context7 Docs"
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                />
              </div>

              <div className="space-y-1.5">
                <Label>传输协议</Label>
                <Select
                  value={form.transport}
                  onValueChange={(v) =>
                    setForm((prev) => ({ ...prev, transport: v as McpTransport }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(TRANSPORT_LABELS) as McpTransport[]).map((transport) => (
                      <SelectItem key={transport} value={transport}>
                        {TRANSPORT_LABELS[transport]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {form.transport === 'local-command' ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-form-command">启动命令</Label>
                    <Input
                      id="mcp-form-command"
                      value={form.command}
                      placeholder="例如：npx / uvx / node"
                      className="font-mono text-xs"
                      onChange={(e) => setForm((prev) => ({ ...prev, command: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-form-args">命令参数（空格分隔）</Label>
                    <Input
                      id="mcp-form-args"
                      value={form.argsText}
                      placeholder="-y @modelcontextprotocol/server-filesystem /path"
                      className="font-mono text-xs"
                      onChange={(e) => setForm((prev) => ({ ...prev, argsText: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-form-cwd">工作目录（可选）</Label>
                    <Input
                      id="mcp-form-cwd"
                      value={form.workingDirectory}
                      placeholder="/Users/you/workspace"
                      className="font-mono text-xs"
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, workingDirectory: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-form-timeout">超时时间（秒）</Label>
                    <Input
                      id="mcp-form-timeout"
                      type="number"
                      min={1}
                      value={form.timeoutSecsText}
                      className="tabular-nums"
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, timeoutSecsText: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="mcp-form-env">环境变量（每行 KEY=VALUE，留空保留原值）</Label>
                    <Textarea
                      id="mcp-form-env"
                      value={form.envText}
                      spellCheck={false}
                      placeholder="GITHUB_TOKEN=ghp_xxx"
                      className="min-h-20 font-mono text-xs"
                      onChange={(e) => setForm((prev) => ({ ...prev, envText: e.target.value }))}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="mcp-form-url">远程端点 URL</Label>
                    <Input
                      id="mcp-form-url"
                      value={form.url}
                      placeholder={
                        form.transport === 'streamable-http'
                          ? 'https://mcp.example.com/mcp'
                          : 'https://mcp.example.com/sse'
                      }
                      className="font-mono text-xs"
                      onChange={(e) => setForm((prev) => ({ ...prev, url: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mcp-form-timeout-remote">请求超时（秒）</Label>
                    <Input
                      id="mcp-form-timeout-remote"
                      type="number"
                      min={1}
                      value={form.timeoutSecsText}
                      className="tabular-nums"
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, timeoutSecsText: e.target.value }))
                      }
                    />
                  </div>
                  <div className="flex items-end justify-between rounded-md border bg-muted/20 px-3 py-2">
                    <Label className="text-xs">保存后立即启用</Label>
                    <Switch
                      checked={form.enabled}
                      onCheckedChange={(enabled) => setForm((prev) => ({ ...prev, enabled }))}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="mcp-form-headers">
                      HTTP 请求头（每行 Header-Name: Value，留空保留原值）
                    </Label>
                    <Textarea
                      id="mcp-form-headers"
                      value={form.headersText}
                      spellCheck={false}
                      placeholder={'Authorization: Bearer sk-...\nX-Workspace-Id: default'}
                      className="min-h-24 font-mono text-xs"
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, headersText: e.target.value }))
                      }
                    />
                  </div>
                </>
              )}
            </div>

            {(formError || error) && (
              <p className="shrink-0 text-xs text-destructive">{formError ?? error}</p>
            )}

            <DialogFooter className="shrink-0 border-t pt-3">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button type="button" onClick={() => void handleSubmitForm()} disabled={saving}>
                {saving && <Spinner size="sm" />}
                保存配置
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface McpCatalogDialogProps {
  open: boolean;
  servers: readonly McpServer[];
  onOpenChange: (open: boolean) => void;
  onInstall: (entry: McpCatalogEntry) => Promise<void>;
}

function McpCatalogDialog({
  open,
  servers,
  onOpenChange,
  onInstall,
}: McpCatalogDialogProps) {
  const [catalog, setCatalog] = useState<McpCatalogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [installingId, setInstallingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    void getMcpCatalog()
      .then((entries) => {
        if (!active) return;
        setCatalog(Array.isArray(entries) ? entries : []);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const categories = useMemo(
    () => Array.from(new Set(catalog.map((c) => c.category))),
    [catalog],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (category !== 'all' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.description.toLowerCase().includes(q) ||
        entry.category.toLowerCase().includes(q)
      );
    });
  }, [catalog, category, query]);

  const handleInstall = async (entry: McpCatalogEntry) => {
    setInstallingId(entry.id);
    setError(null);
    try {
      await onInstall(entry);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[84vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>精选 MCP 模板库</DialogTitle>
          <DialogDescription>
            一键添加社区高频本地与远程 MCP Server，安装后可在列表中补充密钥并测试连接。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 MCP 模板..."
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              onClick={() => setCategory('all')}
              className={cn(
                'claw-press rounded-md border px-2 py-1 text-xs font-medium transition-colors duration-150',
                category === 'all'
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border text-muted-foreground hover:bg-muted/40',
              )}
            >
              全部
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={cn(
                  'claw-press rounded-md border px-2 py-1 text-xs font-medium transition-colors duration-150',
                  category === cat
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-muted/40',
                )}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-1 pt-1 pr-1.5 pb-1">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Spinner size="sm" />
              正在加载精选模板...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              暂无匹配的 MCP 模板
            </div>
          ) : (
            filtered.map((entry) => {
              const alreadyInstalled = isCatalogEntryInstalled(entry, servers);
              const isInstalling = installingId === entry.id;
              const targetSummary =
                entry.transport === 'local-command'
                  ? [entry.command ?? '', ...(entry.args ?? [])].filter(Boolean).join(' ')
                  : (entry.url ?? '');
              return (
                <div
                  key={entry.id}
                  className="claw-panel-enter flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-3.5 transition-colors duration-150 hover:border-primary/30"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold">{entry.name}</span>
                      <Badge variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 py-0 text-[10px]">
                        {entry.category}
                      </Badge>
                      <Badge variant="outline" className="shrink-0 whitespace-nowrap px-1.5 py-0 font-mono text-[10px]">
                        {TRANSPORT_SHORT_LABELS[entry.transport]}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">{entry.description}</p>
                    {targetSummary && (
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {targetSummary}
                      </p>
                    )}
                    {entry.envHints.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="whitespace-nowrap text-[10px] text-muted-foreground">需要环境变量：</span>
                        {entry.envHints.map((hint) => (
                          <code
                            key={hint}
                            className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]"
                          >
                            {hint}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant={alreadyInstalled ? 'outline' : 'default'}
                    className="shrink-0 whitespace-nowrap"
                    disabled={alreadyInstalled || isInstalling}
                    onClick={() => void handleInstall(entry)}
                  >
                    {isInstalling ? <Spinner size="sm" /> : null}
                    {alreadyInstalled ? '已安装' : '一键添加'}
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface McpServerDetailProps {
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

function McpServerDetail({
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
  const [resourcePreview, setResourcePreview] = useState<{
    uri: string;
    text: string;
  } | null>(null);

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
                  {renderStatusSummary(server.status)}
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

      {/* Live Tabbed Schema Viewer: Tools / Resources / Prompts */}
      <section className="space-y-3 rounded-xl border bg-card p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 rounded-lg border bg-surface-subtle p-0.5">
            <button
              type="button"
              onClick={() => setSchemaTab('tools')}
              className={cn(
                'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
                schemaTab === 'tools'
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <WrenchIcon className="size-3" />
              工具 ({server.tools.length})
            </button>
            <button
              type="button"
              onClick={() => setSchemaTab('resources')}
              className={cn(
                'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
                schemaTab === 'resources'
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <FileTextIcon className="size-3" />
              资源 ({resources.length})
            </button>
            <button
              type="button"
              onClick={() => setSchemaTab('prompts')}
              className={cn(
                'claw-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] tabular-nums',
                schemaTab === 'prompts'
                  ? 'bg-background text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <MessageSquareTextIcon className="size-3" />
              提示词 ({prompts.length})
            </button>
          </div>
          {loadingCapabilities && (
            <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
              <Spinner size="sm" />
              同步能力清单…
            </span>
          )}
        </div>

        <div key={schemaTab} className="claw-panel-enter space-y-3">
          {(schemaTab === 'tools' || schemaTab === 'all') && (
            <div className="space-y-1.5">
              {schemaTab === 'all' && (
                <div className="text-xs font-semibold text-foreground">
                  工具 ({server.tools.length})
                </div>
              )}
              {server.tools.length === 0 ? (
                <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                  尚未发现工具，点击右上角「测试连接 & 刷新」拉取 Schema。
                </p>
              ) : (
                <div className="divide-y rounded-lg border">
                  {server.tools.map((tool) => (
                    <div key={tool.runtimeName} className="px-3 py-2 transition-colors duration-150 hover:bg-muted/30">
                      <div className="font-mono text-xs font-medium text-foreground">
                        {tool.originalName}
                      </div>
                      {tool.description && (
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {tool.description}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(schemaTab === 'resources' || schemaTab === 'all') && (
            <div className="space-y-1.5">
              {schemaTab === 'all' && (
                <div className="text-xs font-semibold text-foreground">
                  资源 ({resources.length})
                </div>
              )}
              {resources.length === 0 ? (
                <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                  该 MCP 服务未暴露资源。
                </p>
              ) : (
                <div className="divide-y rounded-lg border">
                  {resources.map((res) => (
                    <button
                      key={res.uri}
                      type="button"
                      onClick={() => void handleInspectResource(res)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-muted/40"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">{res.name}</div>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">
                          {res.uri}
                        </div>
                      </div>
                      <span className="shrink-0 whitespace-nowrap text-[11px] text-primary">预览</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {(schemaTab === 'prompts' || schemaTab === 'all') && (
            <div className="space-y-1.5">
              {schemaTab === 'all' && (
                <div className="text-xs font-semibold text-foreground">
                  提示词 ({prompts.length})
                </div>
              )}
              {prompts.length === 0 ? (
                <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
                  该 MCP 服务未暴露提示词。
                </p>
              ) : (
                <div className="divide-y rounded-lg border">
                  {prompts.map((p) => (
                    <div key={p.name} className="px-3 py-2 transition-colors duration-150 hover:bg-muted/30">
                      <div className="font-mono text-xs font-medium">{p.name}</div>
                      {p.description && (
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {p.description}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {resourcePreview && (
          <div className="claw-panel-enter rounded-lg border bg-surface-subtle p-3">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-mono font-medium">{resourcePreview.uri}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setResourcePreview(null)}
              >
                收起预览
              </button>
            </div>
            <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">
              {resourcePreview.text}
            </pre>
          </div>
        )}
      </section>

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
