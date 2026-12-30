import { useRef, useState } from 'react';
import {
  CheckCircle2Icon,
  DownloadIcon,
  ShieldAlertIcon,
  UploadIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

import { exportBackupJson } from './backup-export';
import { importBackupFile } from './backup-import';

export interface JsonBackupSectionProps {
  conversationsCount: number;
  memoriesCount: number;
  customAgentsCount: number;
  automationsCount: number;
}

/**
 * Provides local JSON backup export (with optional workspace data toggles) and
 * deduplicated two-phase JSON restore UI.
 */
export function JsonBackupSection({
  conversationsCount,
  memoriesCount,
  customAgentsCount,
  automationsCount,
}: JsonBackupSectionProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [includeConversations, setIncludeConversations] = useState(false);
  const [includeMemories, setIncludeMemories] = useState(false);
  const [includeAgents, setIncludeAgents] = useState(false);
  const [includeAutomations, setIncludeAutomations] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleExportJson = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setExporting(true);
    try {
      const result = await exportBackupJson({
        includeConversations,
        includeMemories,
        includeAgents,
        includeAutomations,
      });
      setStatusMessage(result.message);
    } catch (err) {
      setErrorMessage(
        `导出失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setExporting(false);
    }
  };

  const handleImportFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setImporting(true);
    try {
      const summary = await importBackupFile(file);
      setStatusMessage(summary);
    } catch (err) {
      setErrorMessage(
        `导入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setImporting(false);
    }
  };

  const optionalExportItems = [
    {
      id: 'backup-opt-conversations',
      label: '对话与消息记录',
      count: conversationsCount,
      checked: includeConversations,
      onChange: setIncludeConversations,
    },
    {
      id: 'backup-opt-memories',
      label: '长期记忆',
      count: memoriesCount,
      checked: includeMemories,
      onChange: setIncludeMemories,
    },
    {
      id: 'backup-opt-agents',
      label: '自定义 Agent 角色',
      count: customAgentsCount,
      checked: includeAgents,
      onChange: setIncludeAgents,
    },
    {
      id: 'backup-opt-automations',
      label: '定时自动化任务',
      count: automationsCount,
      checked: includeAutomations,
      onChange: setIncludeAutomations,
    },
  ];

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-2xs">
      <div className="space-y-1">
        <h4 className="text-sm font-semibold">配置备份与迁移</h4>
        <p className="text-xs text-muted-foreground">
          一键导出当前全部模型路由、显示偏好、内置工具开关、自定义服务商、MCP 服务器与提示词预设；导入时自动保留并重映射自定义模型引用。
        </p>
      </div>

      {/* Optional Workspace Data Export Scope */}
      <div className="space-y-2 rounded-lg border bg-surface-subtle/50 p-3">
        <div className="text-xs font-medium text-foreground">
          可选附带工作台数据（导出时勾选，导入含该字段的备份时自动去重恢复）
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {optionalExportItems.map((item) => (
            <label
              key={item.id}
              htmlFor={item.id}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5 text-xs transition-colors hover:border-primary/40"
            >
              <input
                id={item.id}
                type="checkbox"
                checked={item.checked}
                onChange={(e) => item.onChange(e.target.checked)}
                className="size-3.5 accent-primary dark:[color-scheme:dark]"
              />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                {item.count}
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          disabled={exporting || importing}
          onClick={() => void handleExportJson()}
        >
          {exporting ? <Spinner size="sm" /> : <DownloadIcon className="size-4" />}
          导出 JSON 备份
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={exporting || importing}
          onClick={() => fileInputRef.current?.click()}
        >
          {importing ? <Spinner size="sm" /> : <UploadIcon className="size-4" />}
          从 JSON 备份恢复
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          aria-label="选择 JSON 备份文件"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleImportFile(file);
            e.target.value = '';
          }}
        />
      </div>

      <div className="flex items-start gap-2 rounded-lg border bg-surface-subtle/70 px-3 py-2.5 text-xs text-muted-foreground">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>
          出于安全考虑，导出的 JSON 备份<strong>不会包含任何明文 API 密钥、MCP 环境变量或请求头凭证</strong>。迁移到新设备后请在「模型服务」与「网络搜索」中重新填写密钥。
        </span>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <CheckCircle2Icon className="size-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {errorMessage}
        </div>
      )}
    </section>
  );
}
