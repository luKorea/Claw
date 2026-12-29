import { useEffect, useRef, useState } from 'react';
import {
  BookOpenIcon,
  BrainCircuitIcon,
  CheckCircle2Icon,
  DatabaseIcon,
  DownloadIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  PlugIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldAlertIcon,
  UploadIcon,
} from 'lucide-react';

import { useConversationsStore } from '@/stores/conversations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import type {
  ApprovalMode,
  FontSizeScale,
  MessageDensity,
  SendShortcutMode,
  ThemePreset,
  WebSearchEngine,
} from '@/types/workstation';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

const VALID_THEME_PRESETS: readonly ThemePreset[] = [
  'cherry-green',
  'cherry-crimson',
  'graphite',
  'cobalt-blue',
  'claude-amber',
  'violet',
];

function isThemePreset(value: unknown): value is ThemePreset {
  return (
    typeof value === 'string' &&
    (VALID_THEME_PRESETS as readonly string[]).includes(value)
  );
}

interface ClawBackupPayload {
  schemaVersion: 2;
  exportedAt: string;
  settings: {
    theme: 'light' | 'dark' | 'system';
    themePreset?: ThemePreset;
    customCss?: string;
    defaultModel: string;
    defaultImageModel?: string;
    defaultVideoModel?: string;
    quickModel: string;
    translationModel: string;
    defaultThinkingEnabled: boolean;
    defaultThinkingBudget: number;
    defaultApprovalMode: ApprovalMode;
    disabledProviders: string[];
    providerHiddenModels: Record<string, string[]>;
    providerCustomModels: Record<string, string[]>;
    providerBaseUrlOverrides: Record<string, string>;
    webSearchProvider: WebSearchEngine;
    webSearchBaseUrl: string;
    webSearchMaxResults: number;
    webFetchEnabled: boolean;
    fontSize: FontSizeScale;
    messageDensity: MessageDensity;
    sendShortcut: SendShortcutMode;
    closeToTray: boolean;
  };
  disabledTools: string[];
  customProviders: Array<{
    name: string;
    protocol: 'openai-compatible' | 'anthropic-compatible';
    baseUrl: string;
    modelIds: string[];
    selectedModelId: string;
    supportsThinking: boolean;
    supportsTools: boolean;
    streamMode: 'auto' | 'stream' | 'non-stream';
    enabled: boolean;
  }>;
  mcpServers: Array<{
    name: string;
    transport: string;
    command: string;
    args: string[];
    url?: string;
    enabled: boolean;
  }>;
  prompts: Array<{
    name: string;
    content: string;
    builtin: number;
  }>;
  stats: {
    conversations: number;
    knowledgeBases: number;
    memories: number;
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

function sanitizeStringArrayRecord(value: unknown): Record<string, string[]> {
  if (!isObject(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(value)) {
    const cleaned = sanitizeStringArray(list);
    if (cleaned.length > 0) {
      result[key] = cleaned;
    }
  }
  return result;
}

export function DataBackupPanel() {
  const conversationsCount = useConversationsStore((s) => s.list.length);
  const knowledgeBasesCount = useKnowledgeStore((s) => s.knowledgeBases.length);
  const hydrateKnowledge = useKnowledgeStore((s) => s.hydrate);
  const memoriesCount = useMemoriesStore((s) => s.memories.length);
  const hydrateMemories = useMemoriesStore((s) => s.hydrate);
  const prompts = usePromptsStore((s) => s.list);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const hydrateCustom = useCustomProvidersStore((s) => s.hydrate);
  const createCustomProvider = useCustomProvidersStore((s) => s.createProvider);
  const mcpServers = useMcpServersStore((s) => s.servers);
  const hydrateMcp = useMcpServersStore((s) => s.hydrate);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshStats = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([
        hydrateKnowledge({ force: true }),
        hydrateMemories(undefined, { force: true }),
        hydrateCustom({ force: true }),
        hydrateMcp({ force: true }),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void Promise.allSettled([
      hydrateKnowledge(),
      hydrateMemories(),
      hydrateCustom(),
      hydrateMcp(),
    ]);
  }, [hydrateCustom, hydrateKnowledge, hydrateMcp, hydrateMemories]);

  const handleExportJson = () => {
    setErrorMessage(null);
    const s = useSettingsStore.getState();
    const disabledTools = useToolsStore.getState().disabled;

    const payload: ClawBackupPayload = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      settings: {
        theme: s.theme,
        themePreset: s.themePreset,
        customCss: s.customCss,
        defaultModel: s.defaultModel,
        defaultImageModel: s.defaultImageModel,
        defaultVideoModel: s.defaultVideoModel,
        quickModel: s.quickModel,
        translationModel: s.translationModel,
        defaultThinkingEnabled: s.defaultThinkingEnabled,
        defaultThinkingBudget: s.defaultThinkingBudget,
        defaultApprovalMode: s.defaultApprovalMode,
        disabledProviders: [...s.disabledProviders],
        providerHiddenModels: { ...s.providerHiddenModels },
        providerCustomModels: { ...s.providerCustomModels },
        providerBaseUrlOverrides: { ...s.providerBaseUrlOverrides },
        webSearchProvider: s.webSearchProvider,
        webSearchBaseUrl: s.webSearchBaseUrl,
        webSearchMaxResults: s.webSearchMaxResults,
        webFetchEnabled: s.webFetchEnabled,
        fontSize: s.fontSize,
        messageDensity: s.messageDensity,
        sendShortcut: s.sendShortcut,
        closeToTray: s.closeToTray,
      },
      disabledTools: [...disabledTools],
      customProviders: customProviders.map((p) => ({
        name: p.name,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        modelIds: [...p.modelIds],
        selectedModelId: p.selectedModelId,
        supportsThinking: p.supportsThinking,
        supportsTools: p.supportsTools,
        streamMode: p.streamMode,
        enabled: p.enabled,
      })),
      mcpServers: mcpServers.map((m) => ({
        name: m.name,
        transport: m.transport,
        command: m.command,
        args: [...m.args],
        url: m.url,
        enabled: m.enabled,
      })),
      prompts: prompts.map((p) => ({
        name: p.name,
        content: p.content,
        builtin: p.builtin,
      })),
      stats: {
        conversations: conversationsCount,
        knowledgeBases: knowledgeBasesCount,
        memories: memoriesCount,
      },
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `claw-backup-${dateStamp}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setStatusMessage(`已导出配置备份文件 claw-backup-${dateStamp}.json（已自动脱敏，不含 API 密钥）`);
  };

  const handleImportFile = async (file: File) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (!isObject(parsed) || !isObject(parsed.settings)) {
        throw new Error('备份文件格式无效：缺少 settings 配置节点');
      }

      const incoming = parsed.settings;
      const store = useSettingsStore.getState();

      if (
        incoming.theme === 'light' ||
        incoming.theme === 'dark' ||
        incoming.theme === 'system'
      ) {
        store.setTheme(incoming.theme);
      }
      if (isThemePreset(incoming.themePreset)) {
        store.setThemePreset(incoming.themePreset);
      }
      if (typeof incoming.customCss === 'string') {
        store.setCustomCss(incoming.customCss);
      }
      if (typeof incoming.defaultModel === 'string' && incoming.defaultModel) {
        store.setDefaultModel(incoming.defaultModel);
      }
      if (
        typeof incoming.defaultImageModel === 'string' &&
        incoming.defaultImageModel.trim()
      ) {
        store.setDefaultImageModel(incoming.defaultImageModel);
      }
      if (
        typeof incoming.defaultVideoModel === 'string' &&
        incoming.defaultVideoModel.trim()
      ) {
        store.setDefaultVideoModel(incoming.defaultVideoModel);
      }
      if (typeof incoming.quickModel === 'string') {
        store.setQuickModel(incoming.quickModel);
      }
      if (typeof incoming.translationModel === 'string') {
        store.setTranslationModel(incoming.translationModel);
      }
      if (typeof incoming.defaultThinkingEnabled === 'boolean') {
        store.setDefaultThinkingEnabled(incoming.defaultThinkingEnabled);
      }
      if (
        typeof incoming.defaultThinkingBudget === 'number' &&
        incoming.defaultThinkingBudget >= 1024
      ) {
        store.setDefaultThinkingBudget(incoming.defaultThinkingBudget);
      }
      if (
        incoming.defaultApprovalMode === 'read-only' ||
        incoming.defaultApprovalMode === 'ask' ||
        incoming.defaultApprovalMode === 'workspace-auto' ||
        incoming.defaultApprovalMode === 'full-auto'
      ) {
        store.setDefaultApprovalMode(incoming.defaultApprovalMode);
      }
      if (
        incoming.webSearchProvider === 'duckduckgo' ||
        incoming.webSearchProvider === 'tavily' ||
        incoming.webSearchProvider === 'brave' ||
        incoming.webSearchProvider === 'searxng'
      ) {
        store.setWebSearchProvider(incoming.webSearchProvider);
      }
      if (typeof incoming.webSearchBaseUrl === 'string') {
        store.setWebSearchBaseUrl(incoming.webSearchBaseUrl);
      }
      if (typeof incoming.webSearchMaxResults === 'number') {
        store.setWebSearchMaxResults(incoming.webSearchMaxResults);
      }
      if (typeof incoming.webFetchEnabled === 'boolean') {
        store.setWebFetchEnabled(incoming.webFetchEnabled);
      }
      if (
        incoming.fontSize === 'sm' ||
        incoming.fontSize === 'md' ||
        incoming.fontSize === 'lg'
      ) {
        store.setFontSize(incoming.fontSize);
      }
      if (
        incoming.messageDensity === 'compact' ||
        incoming.messageDensity === 'comfortable'
      ) {
        store.setMessageDensity(incoming.messageDensity);
      }
      if (
        incoming.sendShortcut === 'enter' ||
        incoming.sendShortcut === 'mod+enter'
      ) {
        store.setSendShortcut(incoming.sendShortcut);
      }
      if (typeof incoming.closeToTray === 'boolean') {
        store.setCloseToTray(incoming.closeToTray);
      }
      if (isObject(incoming.providerBaseUrlOverrides)) {
        for (const [providerId, url] of Object.entries(
          incoming.providerBaseUrlOverrides,
        )) {
          if (typeof url === 'string') {
            store.setProviderBaseUrlOverride(providerId, url);
          }
        }
      }
      if (Array.isArray(incoming.disabledProviders)) {
        useSettingsStore.setState({
          disabledProviders: sanitizeStringArray(incoming.disabledProviders),
        });
      }
      if (isObject(incoming.providerHiddenModels)) {
        useSettingsStore.setState({
          providerHiddenModels: sanitizeStringArrayRecord(
            incoming.providerHiddenModels,
          ),
        });
      }
      if (isObject(incoming.providerCustomModels)) {
        useSettingsStore.setState({
          providerCustomModels: sanitizeStringArrayRecord(
            incoming.providerCustomModels,
          ),
        });
      }

      if (Array.isArray(parsed.disabledTools)) {
        const cleanDisabled = parsed.disabledTools.filter(
          (item): item is string => typeof item === 'string',
        );
        useToolsStore.setState({ disabled: cleanDisabled });
      }

      let importedProviders = 0;
      if (Array.isArray(parsed.customProviders)) {
        const existingNames = new Set(customProviders.map((p) => p.name));
        for (const item of parsed.customProviders) {
          if (!isObject(item)) continue;
          if (
            typeof item.name !== 'string' ||
            typeof item.baseUrl !== 'string' ||
            !Array.isArray(item.modelIds) ||
            existingNames.has(item.name)
          ) {
            continue;
          }
          const modelIds = item.modelIds.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0,
          );
          if (modelIds.length === 0) continue;
          await createCustomProvider({
            name: item.name,
            protocol:
              item.protocol === 'anthropic-compatible'
                ? 'anthropic-compatible'
                : 'openai-compatible',
            baseUrl: item.baseUrl,
            modelIds,
            selectedModelId:
              typeof item.selectedModelId === 'string' &&
              modelIds.includes(item.selectedModelId)
                ? item.selectedModelId
                : modelIds[0]!,
            supportsThinking: Boolean(item.supportsThinking),
            supportsTools: Boolean(item.supportsTools),
            streamMode:
              item.streamMode === 'stream' || item.streamMode === 'non-stream'
                ? item.streamMode
                : 'auto',
          });
          importedProviders += 1;
        }
      }

      setStatusMessage(
        importedProviders > 0
          ? `备份恢复成功：已同步偏好设置并新增 ${importedProviders} 个自定义服务商`
          : '备份恢复成功：偏好设置与工具开关已同步生效',
      );
    } catch (err) {
      setErrorMessage(
        `导入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const statCards = [
    {
      label: '本地会话',
      value: conversationsCount,
      icon: MessageSquareIcon,
      tone: 'text-primary bg-primary/10',
    },
    {
      label: '知识库',
      value: knowledgeBasesCount,
      icon: BookOpenIcon,
      tone: 'text-emerald-600 bg-emerald-500/10 dark:text-emerald-400',
    },
    {
      label: '长期记忆',
      value: memoriesCount,
      icon: BrainCircuitIcon,
      tone: 'text-indigo-600 bg-indigo-500/10 dark:text-indigo-400',
    },
    {
      label: '提示词预设',
      value: prompts.length,
      icon: MessageSquareTextIcon,
      tone: 'text-amber-600 bg-amber-500/10 dark:text-amber-400',
    },
    {
      label: '自定义服务商',
      value: customProviders.length,
      icon: ServerIcon,
      tone: 'text-sky-600 bg-sky-500/10 dark:text-sky-400',
    },
    {
      label: 'MCP 服务器',
      value: mcpServers.length,
      icon: PlugIcon,
      tone: 'text-violet-600 bg-violet-500/10 dark:text-violet-400',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Live SQLite Stats */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DatabaseIcon className="size-4 text-primary" />
            <h4 className="text-sm font-semibold">本机 SQLite 数据统计</h4>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            disabled={refreshing}
            onClick={() => void refreshStats()}
          >
            {refreshing ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3" />}
            刷新统计
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {statCards.map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.label}
                className="flex items-center gap-3 rounded-xl border bg-card p-3.5 shadow-2xs"
              >
                <div
                  className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${card.tone}`}
                >
                  <Icon className="size-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-lg font-semibold leading-tight text-foreground tabular-nums">
                    {card.value}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    {card.label}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Export & Import */}
      <section className="space-y-4 rounded-xl border bg-card p-5 shadow-2xs">
        <div className="space-y-1">
          <h4 className="text-sm font-semibold">配置备份与迁移</h4>
          <p className="text-xs text-muted-foreground">
            一键导出当前全部模型路由、显示偏好、内置工具开关与自定义服务商清单为 JSON 文件，或从备份文件无损恢复。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={handleExportJson}>
            <DownloadIcon className="size-4" />
            导出 JSON 备份
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon className="size-4" />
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
            出于安全考虑，导出的 JSON 备份<strong>不会包含任何明文 API 密钥、MCP 环境变量或请求头凭证</strong>。迁移到新设备后请在「模型服务」中重新填写密钥。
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
    </div>
  );
}
