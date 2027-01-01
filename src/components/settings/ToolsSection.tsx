import { useMemo, useState } from 'react';
import {
  CheckCircle2Icon,
  EyeIcon,
  FolderCheckIcon,
  GlobeIcon,
  LockIcon,
  MonitorIcon,
  RadioIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ZapIcon,
} from 'lucide-react';

import {
  browserDetectRuntime,
  getBrowserAgentSettings,
  saveBrowserAgentSettings,
} from '@/lib/agi/browser-tools';
import type { BrowserRuntimeStatus } from '@/lib/agi/types';
import { useI18n } from '@/lib/i18n';
import { useToolsStore } from '@/stores/tools';
import { useSettingsStore } from '@/stores/settings';
import { useToolEnabled } from '@/hooks/useToolEnabled';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import { cn } from '@/lib/utils';
import type { ToolDefinition } from '@/types/tool';
import type { ApprovalMode } from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface ApprovalPolicyOption {
  id: ApprovalMode;
  label: string;
  tag?: string;
  description: string;
  icon: typeof ShieldCheckIcon;
  tone: string;
}

const APPROVAL_POLICIES: readonly ApprovalPolicyOption[] = [
  {
    id: 'read-only',
    label: '只读',
    description: '仅允许读取文件与检索，拦截所有写文件与终端命令。',
    icon: EyeIcon,
    tone: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'ask',
    label: '询问（推荐）',
    tag: '推荐',
    description: '写文件与执行终端命令前弹窗审批，支持单次或本会话放行。',
    icon: ShieldCheckIcon,
    tone: 'text-primary',
  },
  {
    id: 'workspace-auto',
    label: '工作区自动',
    description: '当前工作区内的代码修改自动放行，终端命令仍需人工确认。',
    icon: FolderCheckIcon,
    tone: 'text-amber-600 dark:text-amber-400',
  },
  {
    id: 'full-auto',
    label: '全自动',
    tag: '高风险',
    description: '模型可自主读写文件并执行终端命令，仅建议在受信任沙箱仓库启用。',
    icon: ZapIcon,
    tone: 'text-rose-600 dark:text-rose-400',
  },
];

interface ToolGroupDef {
  id: string;
  label: string;
  description: string;
  categories: ReadonlyArray<NonNullable<ToolDefinition['category']>>;
}

const TOOL_GROUPS: readonly ToolGroupDef[] = [
  {
    id: 'filesystem',
    label: '文件系统',
    description: '读取目录、查看代码与受审批的文件写入/补丁编辑',
    categories: ['filesystem'],
  },
  {
    id: 'search',
    label: '代码检索',
    description: '在工作区内快速执行正则文本检索与文件通配查找',
    categories: ['search'],
  },
  {
    id: 'shell',
    label: '终端执行',
    description: '本机命令执行与流式终端输出（高风险，走审批门禁）',
    categories: ['shell'],
  },
  {
    id: 'web',
    label: '联网工具',
    description: '网页抓取清洗与实时技术资料搜索',
    categories: ['web'],
  },
  {
    id: 'knowledge-memory',
    label: '知识库与长期记忆',
    description: '本地混合 RAG 召回与跨会话长期记忆写入',
    categories: ['knowledge', 'memory'],
  },
  {
    id: 'canvas-agent',
    label: '画布与子代理',
    description: '生成实时预览 Artifact 与派生独立子代理任务',
    categories: ['artifact', 'agent'],
  },
];

/**
 * 规范化中文工具描述中的半角括号与半角逗号为中文全角标点
 */
function normalizeChineseToolDescription(text: string): string {
  return text
    .replace(/\(([^()]*[\u4e00-\u9fff][^()]*)\)/g, '（$1）')
    .replace(/([\u4e00-\u9fff]),\s*/g, '$1，')
    .replace(/,\s*([\u4e00-\u9fff])/g, '，$1');
}

function RiskBadge({ tool }: { tool: ToolDefinition }) {
  if (tool.risk === 'shell') {
    return (
      <Badge variant="destructive" className="shrink-0 whitespace-nowrap text-[10px]">
        终端执行
      </Badge>
    );
  }
  if (tool.risk === 'write') {
    return (
      <Badge
        variant="outline"
        className="shrink-0 whitespace-nowrap border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
      >
        需审批写操作
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="shrink-0 whitespace-nowrap border-emerald-500/30 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-300"
    >
      只读
    </Badge>
  );
}

function ToolRow({ tool }: { tool: ToolDefinition }) {
  const toolEnabled = useToolEnabled(tool.name);
  const setDisabled = useToolsStore((s) => s.setDisabled);
  const webFetchEnabled = useSettingsStore((s) => s.webFetchEnabled);
  const setWebFetchEnabled = useSettingsStore((s) => s.setWebFetchEnabled);

  const isWebFetch = tool.name === 'web_fetch';
  const isEnabled = isWebFetch ? toolEnabled && webFetchEnabled : toolEnabled;
  const isWriteFile = tool.name === 'write_file';
  const isHighRisk = isWriteFile || tool.risk === 'shell';

  const handleToggle = (enabled: boolean) => {
    setDisabled(tool.name, !enabled);
    if (isWebFetch) {
      setWebFetchEnabled(enabled);
    }
  };

  return (
    <Card
      className={cn(
        'flex h-full items-start gap-3 p-3.5 shadow-2xs transition-colors',
        isHighRisk && 'border-destructive/30 bg-destructive/5',
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs font-semibold">{tool.name}</span>
          <RiskBadge tool={tool} />
          {isWriteFile && (
            <Badge variant="destructive" className="shrink-0 whitespace-nowrap text-[10px]">
              危险
            </Badge>
          )}
        </div>
        <p
          className={cn(
            'text-xs leading-relaxed text-muted-foreground',
            isWriteFile && 'text-destructive',
          )}
        >
          {normalizeChineseToolDescription(tool.description)}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <Label className="whitespace-nowrap text-[11px] text-muted-foreground">
          {isEnabled ? '启用' : '禁用'}
        </Label>
        <Switch
          aria-label={`启用工具 ${tool.name}`}
          checked={isEnabled}
          onCheckedChange={handleToggle}
        />
      </div>
    </Card>
  );
}

export function ToolsSection() {
  const { t } = useI18n();
  const disabled = useToolsStore((s) => s.disabled);
  const webFetchEnabled = useSettingsStore((s) => s.webFetchEnabled);
  const defaultApprovalMode = useSettingsStore((s) => s.defaultApprovalMode);
  const setDefaultApprovalMode = useSettingsStore(
    (s) => s.setDefaultApprovalMode,
  );

  const [browserSettings, setBrowserSettings] = useState(() =>
    getBrowserAgentSettings(),
  );
  const [browserPathDraft, setBrowserPathDraft] = useState(
    () => getBrowserAgentSettings().executablePath,
  );
  const [detectingBrowser, setDetectingBrowser] = useState(false);
  const [detectedRuntime, setDetectedRuntime] =
    useState<BrowserRuntimeStatus | null>(null);

  const handleCommitBrowserPath = (nextPath: string) => {
    const updated = saveBrowserAgentSettings({ executablePath: nextPath });
    setBrowserSettings(updated);
    setBrowserPathDraft(updated.executablePath);
  };

  const handleToggleAllowLocalhost = (allowed: boolean) => {
    const updated = saveBrowserAgentSettings({ allowLocalhost: allowed });
    setBrowserSettings(updated);
  };

  const handleDetectBrowser = async () => {
    setDetectingBrowser(true);
    try {
      const status = await browserDetectRuntime(
        browserPathDraft.trim() || undefined,
      );
      setDetectedRuntime(status);
    } finally {
      setDetectingBrowser(false);
    }
  };

  const grouped = useMemo(() => {
    const disabledSet = new Set(disabled);
    if (!webFetchEnabled) disabledSet.add('web_fetch');
    return TOOL_GROUPS.map((group) => {
      const tools = BUILTIN_TOOLS.filter(
        (tool) => tool.category && group.categories.includes(tool.category),
      );
      const enabledCount = tools.filter((t) => !disabledSet.has(t.name)).length;
      return { ...group, tools, enabledCount };
    }).filter((group) => group.tools.length > 0);
  }, [disabled, webFetchEnabled]);

  const totalEnabled = useMemo(() => {
    const disabledSet = new Set(disabled);
    if (!webFetchEnabled) disabledSet.add('web_fetch');
    return BUILTIN_TOOLS.filter((t) => !disabledSet.has(t.name)).length;
  }, [disabled, webFetchEnabled]);

  return (
    <div className="space-y-6">
      {/* Default Execution Approval Policy (4-card selector) */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldAlertIcon className="size-4 text-primary" />
          <div>
            <h3 className="text-sm font-semibold">默认执行审批策略</h3>
            <p className="text-xs text-muted-foreground">
              决定新建工作区与对话中，模型调用写文件与终端工具时的默认放行边界。
            </p>
          </div>
        </div>

        <div className="grid auto-rows-fr gap-2.5 sm:grid-cols-2">
          {APPROVAL_POLICIES.map((policy) => {
            const Icon = policy.icon;
            const selected = defaultApprovalMode === policy.id;
            return (
              <button
                key={policy.id}
                type="button"
                aria-pressed={selected}
                onClick={() => setDefaultApprovalMode(policy.id)}
                className={cn(
                  'flex h-full flex-col justify-between rounded-xl border p-3.5 text-left transition-all',
                  selected
                    ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
                    : 'border-border bg-card hover:border-primary/40 hover:bg-muted/25',
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className={cn('size-4', policy.tone)} />
                    <span className="text-xs font-semibold text-foreground">
                      {policy.label}
                    </span>
                    {policy.tag === '高风险' && (
                      <Badge
                        variant="outline"
                        className="border-rose-500/35 bg-rose-500/10 px-1.5 py-0 text-[10px] text-rose-600 dark:text-rose-400"
                      >
                        {policy.tag}
                      </Badge>
                    )}
                  </div>
                  {selected && (
                    <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
                  )}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                  {policy.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Browser Agent (Local Chrome / Edge CDP) Settings */}
      <section
        data-testid="browser-agent-settings"
        className="space-y-3 border-t pt-5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <MonitorIcon className="size-4 text-primary" />
            <div>
              <h3 className="text-sm font-semibold">
                {t('settings.browser.title')}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t('settings.browser.desc')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={detectingBrowser}
            onClick={() => void handleDetectBrowser()}
            className="h-7.5 shrink-0 gap-1.5 text-xs"
          >
            <RefreshCwIcon
              className={cn('size-3', detectingBrowser && 'animate-spin')}
            />
            {t('settings.browser.detectBtn')}
          </Button>
        </div>

        <Card className="space-y-4 p-4 shadow-2xs">
          <div className="space-y-1.5">
            <Label
              htmlFor="browser-executable-path"
              className="text-xs font-medium"
            >
              {t('settings.browser.pathLabel')}
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="browser-executable-path"
                aria-label={t('settings.browser.pathLabel')}
                value={browserPathDraft}
                onChange={(e) => setBrowserPathDraft(e.target.value)}
                onBlur={() => handleCommitBrowserPath(browserPathDraft)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleCommitBrowserPath(browserPathDraft);
                  }
                }}
                placeholder={t('settings.browser.pathPlaceholder')}
                className="h-8 min-w-[220px] flex-1 font-mono text-xs"
              />
              {browserPathDraft && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => handleCommitBrowserPath('')}
                  className="h-8 px-2.5 text-xs"
                >
                  {t('settings.browser.clearBtn')}
                </Button>
              )}
            </div>
            {detectedRuntime && (
              <p
                data-testid="browser-detect-status"
                className={cn(
                  'text-[11px]',
                  detectedRuntime.available
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-amber-700 dark:text-amber-300',
                )}
              >
                {detectedRuntime.available
                  ? t('settings.browser.detected', {
                      path:
                        detectedRuntime.executablePath ??
                        detectedRuntime.browserName ??
                        'Chrome',
                    })
                  : detectedRuntime.error ?? t('settings.browser.notFound')}
              </p>
            )}
          </div>

          <div className="flex items-start justify-between gap-4 border-t border-border/70 pt-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <GlobeIcon className="size-3.5 text-primary" />
                <span>{t('settings.browser.localhostLabel')}</span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {t('settings.browser.localhostDesc')}
              </p>
            </div>
            <Switch
              aria-label={t('settings.browser.localhostLabel')}
              checked={browserSettings.allowLocalhost}
              onCheckedChange={handleToggleAllowLocalhost}
            />
          </div>
        </Card>
      </section>

      {/* OS Computer Use Sandbox (Jarvis Mode) Card */}
      <section
        data-testid="os-computer-use-settings"
        className="space-y-3 border-t pt-5"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <RadioIcon className="size-4 shrink-0 text-primary" />
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">
                {t('settings.osControl.title')}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t('settings.osControl.desc')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            data-testid="open-jarvis-from-settings-btn"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('claw:open-jarvis'));
              }
            }}
            className="h-7.5 shrink-0 gap-1.5 text-xs"
          >
            <RadioIcon className="size-3.5" />
            {t('settings.osControl.openJarvis')}
          </Button>
        </div>

        <Card className="space-y-2.5 p-4 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <LockIcon className="size-3.5 text-rose-600 dark:text-rose-400" />
              <span>{t('settings.osControl.blockedAppsNote')}</span>
            </div>
            <Badge variant="outline" className="font-mono text-[10.5px]">
              {t('settings.osControl.killSwitchHint')}
            </Badge>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            包含 6 项 OS 桌面操控工具（desktop_list_windows、desktop_capture_screen、desktop_ui_tree、desktop_click、desktop_type、desktop_hotkey），严格受分应用 allow/ask/deny 策略与全局急停开关保护。
          </p>
        </Card>
      </section>

      {/* Builtin Tools Categorized Grid */}
      <section className="space-y-4 border-t pt-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">内置工具</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Claw 4.0 内置 {BUILTIN_TOOLS.length} 项自主工具（含本机 CDP Browser Agent 与 6 项 OS 桌面操控工具），关闭后模型将不可调用。写文件、终端与桌面操控受审批与沙箱策略保护。
            </p>
          </div>
          <Badge variant="secondary" className="tabular-nums">
            {totalEnabled} / {BUILTIN_TOOLS.length} 已启用
          </Badge>
        </div>

        <div className="space-y-4">
          {grouped.map((group) => (
            <div key={group.id} className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-foreground">{group.label}</h4>
                  <p className="text-[11px] text-muted-foreground">{group.description}</p>
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {group.enabledCount}/{group.tools.length}
                </span>
              </div>

              <div className="grid gap-2.5 lg:grid-cols-2">
                {group.tools.map((tool) => (
                  <ToolRow key={tool.name} tool={tool} />
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="text-xs text-muted-foreground">
          提示：所有文件操作限制在工作区与 HOME、桌面、文档、下载、临时目录内；edit_file 写入前自动生成可回滚 Checkpoint。
        </p>
      </section>
    </div>
  );
}
