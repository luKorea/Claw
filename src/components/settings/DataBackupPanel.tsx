import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircleIcon,
  BookOpenIcon,
  BotIcon,
  BrainCircuitIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  CloudIcon,
  DatabaseIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  KeyRoundIcon,
  LockIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  PlayIcon,
  PlugIcon,
  RefreshCwIcon,
  SaveIcon,
  ServerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UploadIcon,
} from 'lucide-react';

import {
  CLOUD_SYNC_DEFAULT_PATH,
  CLOUD_SYNC_DEFAULT_REGION,
  CLOUD_SYNC_MIN_PASSPHRASE_LENGTH,
  getCloudSyncSecretStatus,
  performBidirectionalCloudSync,
  saveCloudSyncSecrets,
  testCloudSyncConnection,
  type CloudSyncSecretStatus,
  type CloudSyncTestResult,
} from '@/lib/cloud-sync';
import { conversationApi, messageApi } from '@/lib/db';
import { saveTextFileWithDialog } from '@/lib/file-export';
import { promptApi } from '@/lib/prompts';
import { cn, uuid } from '@/lib/utils';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { useCustomProvidersStore } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { useMcpServersStore } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { useSettingsStore } from '@/stores/settings';
import { useToolsStore } from '@/stores/tools';
import {
  isCustomModelId,
  isCustomProviderId,
  makeCustomModelId,
  parseCustomModelId,
  type CustomProviderId,
} from '@/types/providers';
import type { McpTransport } from '@/types/mcp';
import type {
  ApprovalMode,
  CloudSyncProvider,
  FontSizeScale,
  MemoryCategory,
  MemoryScope,
  MessageDensity,
  SendShortcutMode,
  ThemePreset,
  WebSearchEngine,
} from '@/types/workstation';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';

const CLOUD_SYNC_INTERVAL_OPTIONS = [15, 30, 60] as const;

function formatSyncTimestamp(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '尚未同步';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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

interface ExportedConversationMessage {
  id: string;
  parent_id: string | null;
  role: 'user' | 'assistant';
  content: string;
  thinking: string | null;
  tool_calls: string | null;
  tool_results: string | null;
  attachments?: string | null;
  model: string | null;
  usage: string | null;
  created_at: number;
}

interface ExportedConversation {
  id: string;
  title: string;
  model: string;
  system_prompt: string | null;
  thinking_enabled: number;
  thinking_budget: number | null;
  approval_mode?: ApprovalMode;
  pinned?: number;
  tags?: string | null;
  created_at: number;
  messages: ExportedConversationMessage[];
}

interface ExportedMemory {
  scope: MemoryScope;
  category: MemoryCategory;
  content: string;
  enabled: boolean;
}

interface ExportedAgent {
  name: string;
  avatar: string;
  description: string;
  model?: string | null;
  thinkingBudget?: number | null;
  systemPrompt: string;
  enabledTools: string[];
  mcpServerIds: string[];
  skillNames: string[];
  kbIds: string[];
}

interface ExportedAutomation {
  name: string;
  cronExpr: string;
  prompt: string;
  model?: string | null;
  enabled: boolean;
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
    id?: CustomProviderId;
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
    workingDirectory?: string;
    url?: string;
    timeoutSecs?: number;
    enabled: boolean;
  }>;
  prompts: Array<{
    name: string;
    content: string;
    builtin: number;
  }>;
  conversations?: ExportedConversation[];
  memories?: ExportedMemory[];
  agents?: ExportedAgent[];
  automations?: ExportedAutomation[];
  stats: {
    conversations: number;
    knowledgeBases: number;
    memories: number;
    agents?: number;
    automations?: number;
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

function sanitizeStringArrayRecord(
  value: unknown,
  remapKey?: (key: string) => string,
): Record<string, string[]> {
  if (!isObject(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, list] of Object.entries(value)) {
    const cleaned = sanitizeStringArray(list);
    if (cleaned.length > 0) {
      const mappedKey = remapKey ? remapKey(key) : key;
      result[mappedKey] = cleaned;
    }
  }
  return result;
}

function remapModelReference(
  rawModelId: string,
  providerIdMap: ReadonlyMap<string, CustomProviderId>,
): string {
  const trimmed = rawModelId.trim();
  if (!trimmed) return trimmed;
  if (isCustomModelId(trimmed)) {
    const parsed = parseCustomModelId(trimmed);
    if (parsed) {
      const mapped = providerIdMap.get(parsed.providerId);
      if (mapped) {
        return makeCustomModelId(mapped, parsed.rawModelId);
      }
    }
    return trimmed;
  }
  if (isCustomProviderId(trimmed)) {
    return providerIdMap.get(trimmed) ?? trimmed;
  }
  return trimmed;
}

function normalizeBackupTransport(value: unknown): McpTransport {
  if (value === 'streamable-http' || value === 'sse' || value === 'local-command') {
    return value;
  }
  if (value === 'stdio') return 'local-command';
  return 'local-command';
}

function isValidMemoryCategory(value: unknown): value is MemoryCategory {
  return (
    value === 'preference' ||
    value === 'fact' ||
    value === 'decision' ||
    value === 'workflow'
  );
}

export function DataBackupPanel() {
  const conversations = useConversationsStore((s) => s.list);
  const setConversations = useConversationsStore((s) => s.setList);
  const knowledgeBasesCount = useKnowledgeStore((s) => s.knowledgeBases.length);
  const hydrateKnowledge = useKnowledgeStore((s) => s.hydrate);
  const memories = useMemoriesStore((s) => s.memories);
  const hydrateMemories = useMemoriesStore((s) => s.hydrate);
  const agents = useAgentsStore((s) => s.profiles);
  const hydrateAgents = useAgentsStore((s) => s.hydrate);
  const automations = useAutomationsStore((s) => s.tasks);
  const hydrateAutomations = useAutomationsStore((s) => s.hydrate);
  const prompts = usePromptsStore((s) => s.list);
  const customProviders = useCustomProvidersStore((s) => s.providers);
  const hydrateCustom = useCustomProvidersStore((s) => s.hydrate);
  const createCustomProvider = useCustomProvidersStore((s) => s.createProvider);
  const updateCustomProvider = useCustomProvidersStore((s) => s.updateProvider);
  const mcpServers = useMcpServersStore((s) => s.servers);
  const hydrateMcp = useMcpServersStore((s) => s.hydrate);

  // Cloud Sync Store State
  const cloudSyncEnabled = useSettingsStore((s) => s.cloudSyncEnabled ?? false);
  const cloudSyncProvider = useSettingsStore(
    (s) => s.cloudSyncProvider ?? 'webdav',
  );
  const cloudSyncEndpoint = useSettingsStore((s) => s.cloudSyncEndpoint ?? '');
  const cloudSyncBucket = useSettingsStore((s) => s.cloudSyncBucket ?? '');
  const cloudSyncRegion = useSettingsStore(
    (s) => s.cloudSyncRegion ?? CLOUD_SYNC_DEFAULT_REGION,
  );
  const cloudSyncPath = useSettingsStore(
    (s) => s.cloudSyncPath ?? CLOUD_SYNC_DEFAULT_PATH,
  );
  const cloudSyncUsername = useSettingsStore((s) => s.cloudSyncUsername ?? '');
  const cloudSyncAutoIntervalMins = useSettingsStore(
    (s) => s.cloudSyncAutoIntervalMins ?? 15,
  );
  const cloudSyncEncryptEnabled = useSettingsStore(
    (s) => s.cloudSyncEncryptEnabled ?? true,
  );
  const cloudSyncIncludeApiKeys = useSettingsStore(
    (s) => s.cloudSyncIncludeApiKeys ?? false,
  );
  const cloudSyncLastSyncedAt = useSettingsStore(
    (s) => s.cloudSyncLastSyncedAt ?? null,
  );
  const cloudSyncLastStatus = useSettingsStore(
    (s) => s.cloudSyncLastStatus ?? null,
  );
  const updateCloudSyncSettings = useSettingsStore(
    (s) => s.updateCloudSyncSettings,
  );

  // Cloud Sync Form & Secret Local State (Secrets NEVER persisted to localStorage)
  const [syncEndpointDraft, setSyncEndpointDraft] = useState(cloudSyncEndpoint);
  const [syncBucketDraft, setSyncBucketDraft] = useState(cloudSyncBucket);
  const [syncRegionDraft, setSyncRegionDraft] = useState(cloudSyncRegion);
  const [syncPathDraft, setSyncPathDraft] = useState(cloudSyncPath);
  const [syncUsernameDraft, setSyncUsernameDraft] = useState(cloudSyncUsername);
  const [remoteSecretInput, setRemoteSecretInput] = useState('');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [showRemoteSecret, setShowRemoteSecret] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [secretStatus, setSecretStatus] = useState<CloudSyncSecretStatus>({
    hasRemoteSecret: false,
    hasPassphrase: false,
  });
  const [savingSyncConfig, setSavingSyncConfig] = useState(false);
  const [testingSync, setTestingSync] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncTestResult, setSyncTestResult] =
    useState<CloudSyncTestResult | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [includeConversations, setIncludeConversations] = useState(false);
  const [includeMemories, setIncludeMemories] = useState(false);
  const [includeAgents, setIncludeAgents] = useState(false);
  const [includeAutomations, setIncludeAutomations] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const customAgentsCount = agents.filter((a) => !a.builtin).length;

  const refreshSecretStatus = useCallback(async () => {
    try {
      const next = await getCloudSyncSecretStatus();
      setSecretStatus(next);
    } catch {
      setSecretStatus({ hasRemoteSecret: false, hasPassphrase: false });
    }
  }, []);

  useEffect(() => {
    setSyncEndpointDraft(cloudSyncEndpoint);
  }, [cloudSyncEndpoint]);

  useEffect(() => {
    setSyncBucketDraft(cloudSyncBucket);
  }, [cloudSyncBucket]);

  useEffect(() => {
    setSyncRegionDraft(cloudSyncRegion);
  }, [cloudSyncRegion]);

  useEffect(() => {
    setSyncPathDraft(cloudSyncPath);
  }, [cloudSyncPath]);

  useEffect(() => {
    setSyncUsernameDraft(cloudSyncUsername);
  }, [cloudSyncUsername]);

  const hasUsablePassphrase =
    secretStatus.hasPassphrase ||
    passphraseInput.trim().length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;
  const canEnableApiKeySync = cloudSyncEncryptEnabled && hasUsablePassphrase;
  const passphraseTooShort =
    cloudSyncEncryptEnabled &&
    passphraseInput.trim().length > 0 &&
    passphraseInput.trim().length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;

  const handleSelectSyncProvider = (provider: CloudSyncProvider) => {
    setSyncTestResult(null);
    setSyncError(null);
    updateCloudSyncSettings?.({ cloudSyncProvider: provider });
  };

  const handleToggleEncrypt = (enabled: boolean) => {
    setSyncError(null);
    if (!enabled) {
      updateCloudSyncSettings?.({
        cloudSyncEncryptEnabled: false,
        cloudSyncIncludeApiKeys: false,
      });
    } else {
      updateCloudSyncSettings?.({ cloudSyncEncryptEnabled: true });
    }
  };

  const handleToggleIncludeApiKeys = (enabled: boolean) => {
    if (!canEnableApiKeySync) {
      updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: false });
      return;
    }
    setSyncError(null);
    updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: enabled });
  };

  const persistCloudSyncDraft = async (): Promise<void> => {
    const trimmedPassphrase = passphraseInput.trim();
    if (
      cloudSyncEncryptEnabled &&
      trimmedPassphrase.length > 0 &&
      trimmedPassphrase.length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH
    ) {
      throw new Error(
        `端到端加密口令至少需要 ${CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位字符`,
      );
    }

    const willHavePassphrase =
      secretStatus.hasPassphrase ||
      trimmedPassphrase.length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH;
    const effectiveIncludeApiKeys =
      cloudSyncEncryptEnabled && willHavePassphrase && cloudSyncIncludeApiKeys;

    updateCloudSyncSettings?.({
      cloudSyncProvider,
      cloudSyncEndpoint: syncEndpointDraft.trim(),
      cloudSyncBucket: syncBucketDraft.trim(),
      cloudSyncRegion: syncRegionDraft.trim() || CLOUD_SYNC_DEFAULT_REGION,
      cloudSyncPath: syncPathDraft.trim() || CLOUD_SYNC_DEFAULT_PATH,
      cloudSyncUsername: syncUsernameDraft.trim(),
      cloudSyncIncludeApiKeys: effectiveIncludeApiKeys,
    });

    const secretPayload: { remoteSecret?: string; passphrase?: string } = {};
    if (remoteSecretInput.trim()) {
      secretPayload.remoteSecret = remoteSecretInput.trim();
    }
    if (trimmedPassphrase) {
      secretPayload.passphrase = trimmedPassphrase;
    }

    if (
      secretPayload.remoteSecret !== undefined ||
      secretPayload.passphrase !== undefined
    ) {
      await saveCloudSyncSecrets(secretPayload);
      if (secretPayload.remoteSecret !== undefined) {
        setRemoteSecretInput('');
      }
      if (secretPayload.passphrase !== undefined) {
        setPassphraseInput('');
      }
      await refreshSecretStatus();
    }
  };

  const handleSaveCloudSync = async () => {
    setSavingSyncConfig(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      await persistCloudSyncDraft();
      setSyncNotice('云同步配置已保存，远端密码与加密口令已安全存入本机凭据库');
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSyncConfig(false);
    }
  };

  const handleClearStoredSecret = async (target: 'remoteSecret' | 'passphrase') => {
    setSavingSyncConfig(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      if (target === 'remoteSecret') {
        await saveCloudSyncSecrets({ remoteSecret: '' });
        setSyncNotice('已清除本机凭据库中的远端访问密码');
      } else {
        await saveCloudSyncSecrets({ passphrase: '' });
        updateCloudSyncSettings?.({ cloudSyncIncludeApiKeys: false });
        setSyncNotice('已清除加密口令，并自动关闭「同步 API Key」');
      }
      await refreshSecretStatus();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSyncConfig(false);
    }
  };

  const handleTestCloudSync = async () => {
    setTestingSync(true);
    setSyncError(null);
    setSyncTestResult(null);
    try {
      const result = await testCloudSyncConnection({
        provider: cloudSyncProvider,
        endpoint: syncEndpointDraft.trim(),
        bucket: syncBucketDraft.trim(),
        region: syncRegionDraft.trim() || CLOUD_SYNC_DEFAULT_REGION,
        path: syncPathDraft.trim() || CLOUD_SYNC_DEFAULT_PATH,
        username: syncUsernameDraft.trim(),
        remoteSecret: remoteSecretInput.trim() || undefined,
      });
      setSyncTestResult(result);
      if (!result.ok) {
        setSyncError(result.message || '连接测试未通过');
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingSync(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncingNow(true);
    setSyncError(null);
    setSyncNotice(null);
    try {
      await persistCloudSyncDraft();
      const summary = await performBidirectionalCloudSync();
      setSyncNotice(summary.statusMessage);
      await refreshStats();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingNow(false);
    }
  };

  const refreshStats = async () => {
    setRefreshing(true);
    try {
      await Promise.allSettled([
        hydrateKnowledge({ force: true }),
        hydrateMemories(undefined, { force: true }),
        hydrateCustom({ force: true }),
        hydrateMcp({ force: true }),
        hydrateAgents({ force: true }),
        hydrateAutomations({ force: true }),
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
      hydrateAgents(),
      hydrateAutomations(),
      refreshSecretStatus(),
    ]);
  }, [
    hydrateAgents,
    hydrateAutomations,
    hydrateCustom,
    hydrateKnowledge,
    hydrateMcp,
    hydrateMemories,
    refreshSecretStatus,
  ]);

  const handleExportJson = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setExporting(true);
    try {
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
          id: p.id,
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
          workingDirectory: m.workingDirectory,
          url: m.url,
          timeoutSecs: m.timeoutSecs,
          enabled: m.enabled,
        })),
        prompts: prompts.map((p) => ({
          name: p.name,
          content: p.content,
          builtin: p.builtin,
        })),
        stats: {
          conversations: conversations.length,
          knowledgeBases: knowledgeBasesCount,
          memories: memories.length,
          agents: customAgentsCount,
          automations: automations.length,
        },
      };

      const extraSummary: string[] = [];

      if (includeConversations) {
        const convList = await conversationApi.list().catch(() => conversations);
        const exportedConvs: ExportedConversation[] = [];
        for (const conv of Array.isArray(convList) ? convList : []) {
          const msgs = await messageApi.list(conv.id).catch(() => []);
          exportedConvs.push({
            id: conv.id,
            title: conv.title,
            model: conv.model,
            system_prompt: conv.system_prompt,
            thinking_enabled: conv.thinking_enabled,
            thinking_budget: conv.thinking_budget,
            approval_mode: conv.approval_mode,
            pinned: conv.pinned,
            tags: conv.tags,
            created_at: conv.created_at,
            messages: (Array.isArray(msgs) ? msgs : []).map((m) => ({
              id: m.id,
              parent_id: m.parent_id,
              role: m.role,
              content: m.content,
              thinking: m.thinking,
              tool_calls: m.tool_calls,
              tool_results: m.tool_results,
              attachments: m.attachments,
              model: m.model,
              usage: m.usage,
              created_at: m.created_at,
            })),
          });
        }
        payload.conversations = exportedConvs;
        extraSummary.push(`${exportedConvs.length} 条会话`);
      }

      if (includeMemories) {
        payload.memories = memories.map((m) => ({
          scope: m.scope,
          category: m.category,
          content: m.content,
          enabled: m.enabled,
        }));
        extraSummary.push(`${payload.memories.length} 条记忆`);
      }

      if (includeAgents) {
        const customAgents = agents.filter((a) => !a.builtin);
        payload.agents = customAgents.map((a) => ({
          name: a.name,
          avatar: a.avatar,
          description: a.description,
          model: a.model ?? null,
          thinkingBudget: a.thinkingBudget ?? null,
          systemPrompt: a.systemPrompt,
          enabledTools: [...a.enabledTools],
          mcpServerIds: [...a.mcpServerIds],
          skillNames: [...a.skillNames],
          kbIds: [...a.kbIds],
        }));
        extraSummary.push(`${payload.agents.length} 个 Agent`);
      }

      if (includeAutomations) {
        payload.automations = automations.map((t) => ({
          name: t.name,
          cronExpr: t.cronExpr,
          prompt: t.prompt,
          model: t.model ?? null,
          enabled: t.enabled,
        }));
        extraSummary.push(`${payload.automations.length} 个自动化`);
      }

      const json = JSON.stringify(payload, null, 2);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const fileName = `claw-backup-${dateStamp}.json`;

      const saved = await saveTextFileWithDialog({
        defaultPath: fileName,
        content: json,
        filters: [{ name: 'JSON 备份文件', extensions: ['json'] }],
      });

      if (!saved) {
        setStatusMessage('已取消导出备份文件');
        return;
      }

      setStatusMessage(
        extraSummary.length > 0
          ? `已导出配置备份文件 ${fileName}（含 ${extraSummary.join('、')}；已自动脱敏，不含 API 密钥）`
          : `已导出配置备份文件 ${fileName}（已自动脱敏，不含 API 密钥）`,
      );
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
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      if (!isObject(parsed) || !isObject(parsed.settings)) {
        throw new Error('备份文件格式无效：缺少 settings 配置节点');
      }

      const incoming = parsed.settings;
      const store = useSettingsStore.getState();

      // ── 阶段 1：先恢复自定义服务商并建立 oldId -> newId 映射表，完整还原 enabled 状态 ──
      const providerIdMap = new Map<string, CustomProviderId>();
      let importedProviders = 0;

      if (Array.isArray(parsed.customProviders)) {
        const currentProviders = useCustomProvidersStore.getState().providers;
        const byId = new Map(currentProviders.map((p) => [p.id, p]));
        const byName = new Map(currentProviders.map((p) => [p.name, p]));

        for (const item of parsed.customProviders) {
          if (!isObject(item)) continue;
          if (
            typeof item.name !== 'string' ||
            typeof item.baseUrl !== 'string' ||
            !Array.isArray(item.modelIds)
          ) {
            continue;
          }
          const trimmedName = item.name.trim();
          const modelIds = item.modelIds
            .filter((id): id is string => typeof id === 'string')
            .map((id) => id.trim())
            .filter(Boolean);
          if (!trimmedName || modelIds.length === 0) continue;

          const oldId =
            typeof item.id === 'string' && isCustomProviderId(item.id)
              ? item.id
              : null;
          const existing = (oldId ? byId.get(oldId) : undefined) ?? byName.get(trimmedName);

          if (existing) {
            if (oldId) providerIdMap.set(oldId, existing.id);
            if (typeof item.enabled === 'boolean' && existing.enabled !== item.enabled) {
              await updateCustomProvider(existing.id, { enabled: item.enabled });
            }
            continue;
          }

          const created = await createCustomProvider({
            name: trimmedName,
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
          if (oldId) providerIdMap.set(oldId, created.id);
          byId.set(created.id, created);
          byName.set(created.name, created);

          if (item.enabled === false) {
            await updateCustomProvider(created.id, { enabled: false });
          }
          importedProviders += 1;
        }
      }

      const remapProviderKey = (pid: string): string =>
        providerIdMap.get(pid) ?? pid;

      // ── 阶段 2：先恢复服务商自定义/隐藏/禁用映射，再按新 UUID 重写各角色模型引用 ──
      if (isObject(incoming.providerBaseUrlOverrides)) {
        for (const [providerId, url] of Object.entries(
          incoming.providerBaseUrlOverrides,
        )) {
          if (typeof url === 'string') {
            store.setProviderBaseUrlOverride(remapProviderKey(providerId), url);
          }
        }
      }
      if (Array.isArray(incoming.disabledProviders)) {
        useSettingsStore.setState({
          disabledProviders: sanitizeStringArray(incoming.disabledProviders).map(
            remapProviderKey,
          ),
        });
      }
      if (isObject(incoming.providerHiddenModels)) {
        useSettingsStore.setState({
          providerHiddenModels: sanitizeStringArrayRecord(
            incoming.providerHiddenModels,
            remapProviderKey,
          ),
        });
      }
      if (isObject(incoming.providerCustomModels)) {
        useSettingsStore.setState({
          providerCustomModels: sanitizeStringArrayRecord(
            incoming.providerCustomModels,
            remapProviderKey,
          ),
        });
      }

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
      if (typeof incoming.defaultModel === 'string' && incoming.defaultModel.trim()) {
        store.setDefaultModel(
          remapModelReference(incoming.defaultModel, providerIdMap),
        );
      }
      if (
        typeof incoming.defaultImageModel === 'string' &&
        incoming.defaultImageModel.trim()
      ) {
        store.setDefaultImageModel(
          remapModelReference(incoming.defaultImageModel, providerIdMap),
        );
      }
      if (
        typeof incoming.defaultVideoModel === 'string' &&
        incoming.defaultVideoModel.trim()
      ) {
        store.setDefaultVideoModel(
          remapModelReference(incoming.defaultVideoModel, providerIdMap),
        );
      }
      if (typeof incoming.quickModel === 'string') {
        store.setQuickModel(remapModelReference(incoming.quickModel, providerIdMap));
      }
      if (typeof incoming.translationModel === 'string') {
        store.setTranslationModel(
          remapModelReference(incoming.translationModel, providerIdMap),
        );
      }
      if (typeof incoming.defaultThinkingEnabled === 'boolean') {
        store.setDefaultThinkingEnabled(incoming.defaultThinkingEnabled);
      }
      if (
        typeof incoming.defaultThinkingBudget === 'number' &&
        incoming.defaultThinkingBudget >= 1024
      ) {
        store.setDefaultThinkingBudget(
          Math.min(64000, Math.round(incoming.defaultThinkingBudget)),
        );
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

      // 统一恢复 disabledTools 与 webFetchEnabled（确保两处开关同步）
      if (Array.isArray(parsed.disabledTools)) {
        const cleanDisabled = new Set(
          parsed.disabledTools.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0,
          ),
        );
        if (incoming.webFetchEnabled === false) {
          cleanDisabled.add('web_fetch');
        } else if (incoming.webFetchEnabled === true) {
          cleanDisabled.delete('web_fetch');
        }
        useToolsStore.setState({ disabled: Array.from(cleanDisabled) });
        store.setWebFetchEnabled(!cleanDisabled.has('web_fetch'));
      } else if (typeof incoming.webFetchEnabled === 'boolean') {
        store.setWebFetchEnabled(incoming.webFetchEnabled);
        useToolsStore.getState().setDisabled('web_fetch', !incoming.webFetchEnabled);
      }

      // ── 阶段 3：完整恢复 MCP 服务器与提示词预设 ──
      let importedMcp = 0;
      if (Array.isArray(parsed.mcpServers)) {
        const mcpStore = useMcpServersStore.getState();
        const existingNames = new Set(
          mcpStore.servers.map((s) => s.name.trim().toLowerCase()),
        );
        for (const item of parsed.mcpServers) {
          if (!isObject(item) || typeof item.name !== 'string') continue;
          const name = item.name.trim();
          if (!name || existingNames.has(name.toLowerCase())) continue;

          const transport = normalizeBackupTransport(item.transport);
          const isRemote = transport === 'streamable-http' || transport === 'sse';
          const command = typeof item.command === 'string' ? item.command.trim() : '';
          const url = typeof item.url === 'string' ? item.url.trim() : '';
          if (!isRemote && !command) continue;
          if (isRemote && !url) continue;

          try {
            await mcpStore.createServer({
              name,
              transport,
              command: isRemote ? '' : command,
              args: isRemote ? [] : sanitizeStringArray(item.args),
              workingDirectory:
                !isRemote && typeof item.workingDirectory === 'string'
                  ? item.workingDirectory.trim() || undefined
                  : undefined,
              env: {},
              ...(isRemote ? { url, headers: {} } : {}),
              ...(typeof item.timeoutSecs === 'number' && item.timeoutSecs > 0
                ? { timeoutSecs: Math.floor(item.timeoutSecs) }
                : {}),
              enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
            });
            existingNames.add(name.toLowerCase());
            importedMcp += 1;
          } catch {
            // 单条 MCP 配置异常不阻断其余备份恢复
          }
        }
      }

      let importedPrompts = 0;
      if (Array.isArray(parsed.prompts)) {
        const promptsStore = usePromptsStore.getState();
        const existingPromptNames = new Set(
          promptsStore.list.map((p) => p.name.trim().toLowerCase()),
        );
        for (const item of parsed.prompts) {
          if (!isObject(item)) continue;
          if (item.builtin === 1 || item.builtin === true) continue;
          if (typeof item.name !== 'string' || typeof item.content !== 'string') {
            continue;
          }
          const name = item.name.trim();
          const content = item.content.trim();
          if (!name || !content || existingPromptNames.has(name.toLowerCase())) {
            continue;
          }
          try {
            const created = await promptApi.create({
              name,
              content,
              builtin: false,
            });
            promptsStore.upsert({ ...created, builtin: 0 });
            existingPromptNames.add(name.toLowerCase());
            importedPrompts += 1;
          } catch {
            // 忽略单条失败
          }
        }
      }

      // ── 阶段 4：可选恢复对话、长期记忆、Agent 角色与定时自动化 ──
      let importedMemories = 0;
      if (Array.isArray(parsed.memories)) {
        const memStore = useMemoriesStore.getState();
        const existingMemKeys = new Set(
          memStore.memories.map((m) => `${m.scope}|${m.category}|${m.content.trim()}`),
        );
        for (const item of parsed.memories) {
          if (!isObject(item) || typeof item.content !== 'string') continue;
          const content = item.content.trim();
          if (!content) continue;
          const scope: MemoryScope = item.scope === 'workspace' ? 'workspace' : 'global';
          const category: MemoryCategory = isValidMemoryCategory(item.category)
            ? item.category
            : 'fact';
          const dedupKey = `${scope}|${category}|${content}`;
          if (existingMemKeys.has(dedupKey)) continue;
          try {
            await memStore.saveMemory({
              scope,
              category,
              content,
              enabled: typeof item.enabled === 'boolean' ? item.enabled : true,
            });
            existingMemKeys.add(dedupKey);
            importedMemories += 1;
          } catch {
            // 忽略单条失败
          }
        }
      }

      let importedAgents = 0;
      if (Array.isArray(parsed.agents)) {
        const agentStore = useAgentsStore.getState();
        const existingAgentNames = new Set(
          agentStore.profiles.map((p) => p.name.trim().toLowerCase()),
        );
        for (const item of parsed.agents) {
          if (!isObject(item) || typeof item.name !== 'string') continue;
          const name = item.name.trim();
          if (!name || existingAgentNames.has(name.toLowerCase())) continue;
          try {
            await agentStore.upsertProfile({
              name,
              avatar: typeof item.avatar === 'string' && item.avatar.trim() ? item.avatar : '🤖',
              description: typeof item.description === 'string' ? item.description : '',
              model:
                typeof item.model === 'string' && item.model.trim()
                  ? remapModelReference(item.model, providerIdMap)
                  : null,
              thinkingBudget:
                typeof item.thinkingBudget === 'number' ? item.thinkingBudget : null,
              systemPrompt: typeof item.systemPrompt === 'string' ? item.systemPrompt : '',
              enabledTools: sanitizeStringArray(item.enabledTools),
              mcpServerIds: sanitizeStringArray(item.mcpServerIds),
              skillNames: sanitizeStringArray(item.skillNames),
              kbIds: sanitizeStringArray(item.kbIds),
              builtin: false,
            });
            existingAgentNames.add(name.toLowerCase());
            importedAgents += 1;
          } catch {
            // 忽略单条失败
          }
        }
      }

      let importedAutomations = 0;
      if (Array.isArray(parsed.automations)) {
        const autoStore = useAutomationsStore.getState();
        const existingAutoNames = new Set(
          autoStore.tasks.map((t) => t.name.trim().toLowerCase()),
        );
        for (const item of parsed.automations) {
          if (
            !isObject(item) ||
            typeof item.name !== 'string' ||
            typeof item.cronExpr !== 'string' ||
            typeof item.prompt !== 'string'
          ) {
            continue;
          }
          const name = item.name.trim();
          if (!name || existingAutoNames.has(name.toLowerCase())) continue;
          try {
            await autoStore.upsertTask({
              name,
              cronExpr: item.cronExpr.trim(),
              prompt: item.prompt,
              model:
                typeof item.model === 'string' && item.model.trim()
                  ? remapModelReference(item.model, providerIdMap)
                  : null,
              enabled: typeof item.enabled === 'boolean' ? item.enabled : false,
            });
            existingAutoNames.add(name.toLowerCase());
            importedAutomations += 1;
          } catch {
            // 忽略单条失败
          }
        }
      }

      let importedConversations = 0;
      if (Array.isArray(parsed.conversations)) {
        const existingConvs = useConversationsStore.getState().list;
        const existingConvKeys = new Set(
          existingConvs.map((c) => `${c.title}|${c.created_at}`),
        );
        for (const item of parsed.conversations) {
          if (!isObject(item) || typeof item.title !== 'string') continue;
          const dedupKey = `${item.title}|${String(item.created_at ?? '')}`;
          if (existingConvKeys.has(dedupKey)) continue;
          try {
            const rawModel =
              typeof item.model === 'string' && item.model.trim()
                ? remapModelReference(item.model, providerIdMap)
                : useSettingsStore.getState().defaultModel;
            const createdConv = await conversationApi.create({
              title: item.title,
              model: rawModel,
              system_prompt:
                typeof item.system_prompt === 'string' ? item.system_prompt : null,
              thinking_enabled: Boolean(item.thinking_enabled),
              thinking_budget:
                typeof item.thinking_budget === 'number' ? item.thinking_budget : null,
              approval_mode:
                item.approval_mode === 'read-only' ||
                item.approval_mode === 'ask' ||
                item.approval_mode === 'workspace-auto' ||
                item.approval_mode === 'full-auto'
                  ? item.approval_mode
                  : undefined,
              pinned: Boolean(item.pinned),
              tags: typeof item.tags === 'string' ? item.tags : null,
            });

            if (Array.isArray(item.messages)) {
              const msgIdMap = new Map<string, string>();
              for (const rawMsg of item.messages) {
                if (!isObject(rawMsg) || typeof rawMsg.content !== 'string') continue;
                const role = rawMsg.role === 'assistant' ? 'assistant' : 'user';
                const newMsgId = uuid();
                if (typeof rawMsg.id === 'string' && rawMsg.id) {
                  msgIdMap.set(rawMsg.id, newMsgId);
                }
                const mappedParent =
                  typeof rawMsg.parent_id === 'string' && rawMsg.parent_id
                    ? (msgIdMap.get(rawMsg.parent_id) ?? null)
                    : null;
                await messageApi.save({
                  id: newMsgId,
                  conversation_id: createdConv.id,
                  parent_id: mappedParent,
                  role,
                  content: rawMsg.content,
                  thinking: typeof rawMsg.thinking === 'string' ? rawMsg.thinking : null,
                  tool_calls:
                    typeof rawMsg.tool_calls === 'string' ? rawMsg.tool_calls : null,
                  tool_results:
                    typeof rawMsg.tool_results === 'string' ? rawMsg.tool_results : null,
                  attachments:
                    typeof rawMsg.attachments === 'string' ? rawMsg.attachments : null,
                  model:
                    typeof rawMsg.model === 'string'
                      ? remapModelReference(rawMsg.model, providerIdMap)
                      : null,
                  usage: typeof rawMsg.usage === 'string' ? rawMsg.usage : null,
                });
              }
            }
            existingConvKeys.add(dedupKey);
            importedConversations += 1;
          } catch {
            // 忽略单条会话失败
          }
        }
        if (importedConversations > 0) {
          const refreshedConvs = await conversationApi.list().catch(() => null);
          if (Array.isArray(refreshedConvs)) {
            setConversations(refreshedConvs);
          }
        }
      }

      const details: string[] = [];
      if (importedProviders > 0) details.push(`${importedProviders} 个自定义服务商`);
      if (importedMcp > 0) details.push(`${importedMcp} 个 MCP 服务`);
      if (importedPrompts > 0) details.push(`${importedPrompts} 条提示词`);
      if (importedConversations > 0) details.push(`${importedConversations} 条会话`);
      if (importedMemories > 0) details.push(`${importedMemories} 条记忆`);
      if (importedAgents > 0) details.push(`${importedAgents} 个 Agent`);
      if (importedAutomations > 0) details.push(`${importedAutomations} 个自动化`);

      setStatusMessage(
        details.length > 0
          ? `备份恢复成功：已同步偏好设置并新增 ${details.join('、')}`
          : '备份恢复成功：偏好设置与工具开关已同步生效',
      );
    } catch (err) {
      setErrorMessage(
        `导入失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setImporting(false);
    }
  };

  const statCards = [
    {
      label: '本地会话',
      value: conversations.length,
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
      value: memories.length,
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
    {
      label: '自定义 Agent',
      value: customAgentsCount,
      icon: BotIcon,
      tone: 'text-rose-600 bg-rose-500/10 dark:text-rose-400',
    },
    {
      label: '定时自动化',
      value: automations.length,
      icon: CalendarClockIcon,
      tone: 'text-teal-600 bg-teal-500/10 dark:text-teal-400',
    },
  ];

  const optionalExportItems = [
    {
      id: 'backup-opt-conversations',
      label: '对话与消息记录',
      count: conversations.length,
      checked: includeConversations,
      onChange: setIncludeConversations,
    },
    {
      id: 'backup-opt-memories',
      label: '长期记忆',
      count: memories.length,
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
      count: automations.length,
      checked: includeAutomations,
      onChange: setIncludeAutomations,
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

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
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

      {/* End-to-End Encrypted Multi-Device Cloud Sync */}
      <section
        data-testid="cloud-sync-card"
        className="space-y-5 rounded-xl border bg-card p-5 shadow-2xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CloudIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-sm font-semibold">多设备端到端加密云同步</h4>
                <Badge
                  variant={cloudSyncEncryptEnabled ? 'default' : 'secondary'}
                  className="px-1.5 py-0 text-[10px]"
                >
                  {cloudSyncEncryptEnabled ? 'AES-256-GCM 端到端加密' : '未启用客户端加密'}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                通过 WebDAV 或 S3 兼容对象存储实现多端双向增量合并（会话、消息、记忆、Agent、提示词与自定义服务商）。
              </p>
            </div>
          </div>
          <div
            data-testid="cloud-sync-last-synced"
            className="shrink-0 rounded-md border bg-surface-subtle/70 px-2.5 py-1 font-mono text-[11px] text-muted-foreground tabular-nums"
          >
            上次同步：{formatSyncTimestamp(cloudSyncLastSyncedAt)}
          </div>
        </div>

        {/* Protocol Tabs */}
        <div
          role="tablist"
          aria-label="云同步存储协议"
          className="grid gap-2.5 sm:grid-cols-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={cloudSyncProvider === 'webdav'}
            onClick={() => handleSelectSyncProvider('webdav')}
            className={cn(
              'flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-all',
              cloudSyncProvider === 'webdav'
                ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
                : 'border-border bg-background hover:border-primary/40 hover:bg-muted/25',
            )}
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">WebDAV</div>
              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                坚果云 / Alist / Nextcloud / 群晖
              </div>
            </div>
            {cloudSyncProvider === 'webdav' && (
              <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={cloudSyncProvider === 's3'}
            onClick={() => handleSelectSyncProvider('s3')}
            className={cn(
              'flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-all',
              cloudSyncProvider === 's3'
                ? 'border-primary bg-primary/5 shadow-2xs ring-1 ring-primary/20'
                : 'border-border bg-background hover:border-primary/40 hover:bg-muted/25',
            )}
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">S3 兼容</div>
              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                阿里云 OSS / Cloudflare R2 / MinIO
              </div>
            </div>
            {cloudSyncProvider === 's3' && (
              <CheckCircle2Icon className="size-4 shrink-0 text-primary" />
            )}
          </button>
        </div>

        {/* Protocol Connection Fields */}
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="cloud-sync-endpoint" className="text-xs">
              {cloudSyncProvider === 'webdav' ? '服务地址' : 'Endpoint URL'}
            </Label>
            <Input
              id="cloud-sync-endpoint"
              value={syncEndpointDraft}
              placeholder={
                cloudSyncProvider === 'webdav'
                  ? 'https://dav.jianguoyun.com/dav/'
                  : 'https://<account-id>.r2.cloudflarestorage.com'
              }
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              onChange={(e) => {
                setSyncEndpointDraft(e.target.value);
                setSyncError(null);
              }}
            />
          </div>

          {cloudSyncProvider === 's3' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="cloud-sync-bucket" className="text-xs">
                  Bucket
                </Label>
                <Input
                  id="cloud-sync-bucket"
                  value={syncBucketDraft}
                  placeholder="claw-sync-bucket"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                  onChange={(e) => {
                    setSyncBucketDraft(e.target.value);
                    setSyncError(null);
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cloud-sync-region" className="text-xs">
                  Region
                </Label>
                <Input
                  id="cloud-sync-region"
                  value={syncRegionDraft}
                  placeholder="auto"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-xs"
                  onChange={(e) => {
                    setSyncRegionDraft(e.target.value);
                    setSyncError(null);
                  }}
                />
              </div>
            </>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="cloud-sync-username" className="text-xs">
              {cloudSyncProvider === 'webdav' ? '用户名' : 'Access Key ID'}
            </Label>
            <Input
              id="cloud-sync-username"
              value={syncUsernameDraft}
              placeholder={
                cloudSyncProvider === 'webdav'
                  ? 'name@example.com'
                  : 'Access Key ID'
              }
              autoComplete="off"
              spellCheck={false}
              className={cloudSyncProvider === 's3' ? 'font-mono text-xs' : 'text-xs'}
              onChange={(e) => {
                setSyncUsernameDraft(e.target.value);
                setSyncError(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="cloud-sync-path" className="text-xs">
              {cloudSyncProvider === 'webdav' ? '同步路径' : '对象路径'}
            </Label>
            <Input
              id="cloud-sync-path"
              value={syncPathDraft}
              placeholder={CLOUD_SYNC_DEFAULT_PATH}
              autoComplete="off"
              spellCheck={false}
              className="font-mono text-xs"
              onChange={(e) => {
                setSyncPathDraft(e.target.value);
                setSyncError(null);
              }}
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Label htmlFor="cloud-sync-remote-secret" className="text-xs">
                  {cloudSyncProvider === 'webdav' ? '应用密码' : 'Secret Access Key'}
                </Label>
                {secretStatus.hasRemoteSecret && (
                  <span
                    data-testid="cloud-sync-secret-badge"
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                  >
                    <CheckCircle2Icon className="size-3" />
                    已配置
                  </span>
                )}
              </div>
              {secretStatus.hasRemoteSecret && (
                <button
                  type="button"
                  disabled={savingSyncConfig || syncingNow}
                  onClick={() => void handleClearStoredSecret('remoteSecret')}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive"
                >
                  <Trash2Icon className="size-3" />
                  清除已存凭据
                </button>
              )}
            </div>
            <div className="relative">
              <Input
                id="cloud-sync-remote-secret"
                type={showRemoteSecret ? 'text' : 'password'}
                value={remoteSecretInput}
                placeholder={
                  secretStatus.hasRemoteSecret
                    ? '已安全存入本机凭据库（留空保持不变，输入新值可覆盖）'
                    : cloudSyncProvider === 'webdav'
                      ? '输入 WebDAV 应用专用密码'
                      : '输入 S3 Secret Access Key'
                }
                autoComplete="new-password"
                spellCheck={false}
                className="pr-10 font-mono text-xs"
                onChange={(e) => {
                  setRemoteSecretInput(e.target.value);
                  setSyncError(null);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={showRemoteSecret ? '隐藏访问密码' : '显示访问密码'}
                className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                onClick={() => setShowRemoteSecret((prev) => !prev)}
              >
                {showRemoteSecret ? (
                  <EyeOffIcon className="size-3.5" />
                ) : (
                  <EyeIcon className="size-3.5" />
                )}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              凭据仅通过本机安全存储（Keyring）保存，绝不写入浏览器 localStorage。
            </p>
          </div>
        </div>

        {/* Security & Encryption Sub-Panel */}
        <div className="space-y-3.5 rounded-xl border bg-surface-subtle/60 p-4">
          <div className="flex items-center gap-2">
            <LockIcon className="size-3.5 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              端到端安全与加密策略
            </span>
          </div>

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label
                htmlFor="cloud-sync-encrypt-switch"
                className="text-xs font-medium"
              >
                端到端客户端加密（AES-256-GCM）
              </Label>
              <p className="text-[11px] text-muted-foreground">
                上传前由本机 Rust 引擎以 PBKDF2-SHA256 + AES-256-GCM 加密，云端服务商无法读取任何对话或记忆内容。
              </p>
            </div>
            <Switch
              id="cloud-sync-encrypt-switch"
              aria-label="端到端客户端加密（AES-256-GCM）"
              checked={cloudSyncEncryptEnabled}
              onCheckedChange={handleToggleEncrypt}
            />
          </div>

          {cloudSyncEncryptEnabled && (
            <div className="space-y-1.5 border-t border-border/60 pt-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Label htmlFor="cloud-sync-passphrase" className="text-xs">
                    加密口令
                  </Label>
                  {secretStatus.hasPassphrase && (
                    <span
                      data-testid="cloud-sync-passphrase-badge"
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                    >
                      <ShieldCheckIcon className="size-3" />
                      已配置
                    </span>
                  )}
                </div>
                {secretStatus.hasPassphrase && (
                  <button
                    type="button"
                    disabled={savingSyncConfig || syncingNow}
                    onClick={() => void handleClearStoredSecret('passphrase')}
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive"
                  >
                    <Trash2Icon className="size-3" />
                    清除口令
                  </button>
                )}
              </div>
              <div className="relative">
                <Input
                  id="cloud-sync-passphrase"
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphraseInput}
                  placeholder={
                    secretStatus.hasPassphrase
                      ? '已安全配置加密口令（留空保持不变，输入新口令可更换）'
                      : '输入至少 6 位自定义加密口令'
                  }
                  autoComplete="new-password"
                  spellCheck={false}
                  className="pr-10 font-mono text-xs"
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPassphraseInput(nextVal);
                    setSyncError(null);
                    if (
                      !secretStatus.hasPassphrase &&
                      nextVal.trim().length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH &&
                      cloudSyncIncludeApiKeys
                    ) {
                      updateCloudSyncSettings?.({
                        cloudSyncIncludeApiKeys: false,
                      });
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={showPassphrase ? '隐藏加密口令' : '显示加密口令'}
                  className="absolute top-1/2 right-1 size-7 -translate-y-1/2"
                  onClick={() => setShowPassphrase((prev) => !prev)}
                >
                  {showPassphrase ? (
                    <EyeOffIcon className="size-3.5" />
                  ) : (
                    <EyeIcon className="size-3.5" />
                  )}
                </Button>
              </div>
              {passphraseTooShort ? (
                <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  加密口令至少需要 {CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位字符。
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  至少 6 位字符；换设备时输入同一口令即可解密（口令不会上传云端，请妥善牢记）。
                </p>
              )}
            </div>
          )}

          <div className="space-y-2 border-t border-border/60 pt-3">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-2">
                <KeyRoundIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-0.5">
                  <Label
                    htmlFor="cloud-sync-include-keys-switch"
                    className="text-xs font-medium"
                  >
                    同步 API Key（仅加密态允许）
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    默认关闭；启用后会在 AES-256-GCM 加密封装内同步各模型与搜索服务的 API Key（绝不同步云同步自身密码与口令）。
                  </p>
                </div>
              </div>
              <Switch
                id="cloud-sync-include-keys-switch"
                aria-label="同步 API Key（仅加密态允许）"
                disabled={!canEnableApiKeySync}
                checked={canEnableApiKeySync && cloudSyncIncludeApiKeys}
                onCheckedChange={handleToggleIncludeApiKeys}
              />
            </div>

            {!canEnableApiKeySync && (
              <div
                data-testid="cloud-sync-apikeys-guard-hint"
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
              >
                <ShieldAlertIcon className="size-3.5 shrink-0" />
                <span>
                  安全提示：必须先开启「端到端客户端加密（AES-256-GCM）」并设置至少 6 位加密口令，才能启用 API Key 同步。
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Auto-Sync Schedule */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background/70 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <Switch
              id="cloud-sync-enabled-switch"
              aria-label="启用自动同步"
              checked={cloudSyncEnabled}
              onCheckedChange={(checked) =>
                updateCloudSyncSettings?.({ cloudSyncEnabled: checked })
              }
            />
            <div className="space-y-0.5">
              <Label
                htmlFor="cloud-sync-enabled-switch"
                className="text-xs font-medium"
              >
                启用自动同步
              </Label>
              <p className="text-[11px] text-muted-foreground">
                启动应用后静默拉取合并，并按以下周期自动后台增量同步
              </p>
            </div>
          </div>

          <div
            role="group"
            aria-label="自动同步间隔"
            className="flex items-center gap-1.5"
          >
            {CLOUD_SYNC_INTERVAL_OPTIONS.map((mins) => {
              const active = cloudSyncAutoIntervalMins === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    updateCloudSyncSettings?.({ cloudSyncAutoIntervalMins: mins })
                  }
                  className={cn(
                    'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors tabular-nums',
                    active
                      ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary/20'
                      : 'border-border bg-card text-foreground hover:bg-muted/60',
                  )}
                >
                  {mins} 分钟
                </button>
              );
            })}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={savingSyncConfig || testingSync || syncingNow}
            onClick={() => void handleSaveCloudSync()}
          >
            {savingSyncConfig ? <Spinner size="sm" /> : <SaveIcon className="size-3.5" />}
            保存配置
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={savingSyncConfig || testingSync || syncingNow}
            onClick={() => void handleTestCloudSync()}
          >
            {testingSync ? <Spinner size="sm" /> : <PlayIcon className="size-3.5" />}
            测试连接
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={savingSyncConfig || testingSync || syncingNow}
            onClick={() => void handleSyncNow()}
          >
            {syncingNow ? <Spinner size="sm" /> : <RefreshCwIcon className="size-3.5" />}
            立即同步
          </Button>
        </div>

        {/* Connection Test Result */}
        {syncTestResult && syncTestResult.ok && (
          <div
            role="status"
            data-testid="cloud-sync-test-result"
            className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 tabular-nums"
          >
            <CheckCircle2Icon className="size-4 shrink-0" />
            <span>
              连接正常 · {syncTestResult.latencyMs}ms ·{' '}
              {syncTestResult.remoteExists ? '云端已有同步快照' : '云端尚无快照（首次同步将自动创建）'}
              {syncTestResult.message ? `（${syncTestResult.message}）` : ''}
            </span>
          </div>
        )}

        {/* Sync Result / Last Status */}
        {(syncNotice || cloudSyncLastStatus) && !syncError && (
          <div
            role="status"
            data-testid="cloud-sync-status"
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-2 text-xs',
              !syncNotice && cloudSyncLastStatus?.includes('失败')
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
            )}
          >
            {!syncNotice && cloudSyncLastStatus?.includes('失败') ? (
              <AlertCircleIcon className="size-4 shrink-0" />
            ) : (
              <CheckCircle2Icon className="size-4 shrink-0" />
            )}
            <span>{syncNotice ?? cloudSyncLastStatus}</span>
          </div>
        )}

        {syncError && (
          <div
            role="alert"
            data-testid="cloud-sync-error"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
            <span className="break-all">{syncError}</span>
          </div>
        )}
      </section>

      {/* Export & Import */}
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
    </div>
  );
}
