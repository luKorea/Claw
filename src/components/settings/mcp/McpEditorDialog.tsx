import { useEffect, useState } from 'react';

import { parseMcpConfigJson } from '@/lib/mcp-config-json';
import { cn } from '@/lib/utils';
import type { McpServerInput, McpTransport } from '@/types/mcp';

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

import {
  TRANSPORT_LABELS,
  buildInputFromForm,
  defaultStructuredForm,
  mergeFormIntoJsonText,
  structuredFormFromInput,
  structuredFormFromServer,
  type DialogMode,
  type StructuredFormState,
} from './shared';

export interface McpEditorDialogProps {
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

/**
 * Dual-mode dialog for creating or editing MCP servers via raw JSON or a synchronized
 * structured form covering stdio, Streamable HTTP, and SSE transports.
 */
export function McpEditorDialog({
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
