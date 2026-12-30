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
  FontSizeScale,
  MemoryCategory,
  MemoryScope,
  MessageDensity,
  SendShortcutMode,
  ThemePreset,
  WebSearchEngine,
} from '@/types/workstation';

export const CLOUD_SYNC_INTERVAL_OPTIONS = [15, 30, 60] as const;

export const VALID_THEME_PRESETS: readonly ThemePreset[] = [
  'cherry-green',
  'cherry-crimson',
  'graphite',
  'cobalt-blue',
  'claude-amber',
  'violet',
];

export interface ExportedConversationMessage {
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

export interface ExportedConversation {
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

export interface ExportedMemory {
  scope: MemoryScope;
  category: MemoryCategory;
  content: string;
  enabled: boolean;
}

export interface ExportedAgent {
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

export interface ExportedAutomation {
  name: string;
  cronExpr: string;
  prompt: string;
  model?: string | null;
  enabled: boolean;
}

export interface ClawBackupPayload {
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

export interface BackupExportOptions {
  includeConversations: boolean;
  includeMemories: boolean;
  includeAgents: boolean;
  includeAutomations: boolean;
}

/**
 * Formats a cloud sync timestamp in `YYYY-MM-DD HH:mm` local time.
 */
export function formatSyncTimestamp(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '尚未同步';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Type guard validating whether an unknown value is a supported ThemePreset.
 */
export function isThemePreset(value: unknown): value is ThemePreset {
  return (
    typeof value === 'string' &&
    (VALID_THEME_PRESETS as readonly string[]).includes(value)
  );
}

/**
 * Type guard for plain non-null, non-array object records.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deduplicates and trims an unknown array into non-empty strings.
 */
export function sanitizeStringArray(value: unknown): string[] {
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

/**
 * Sanitizes a record of string arrays and optionally remaps keys.
 */
export function sanitizeStringArrayRecord(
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

/**
 * Rewrites custom provider and model references using the imported old->new UUID map.
 */
export function remapModelReference(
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

/**
 * Normalizes legacy and current MCP transport strings from backup payloads.
 */
export function normalizeBackupTransport(value: unknown): McpTransport {
  if (
    value === 'streamable-http' ||
    value === 'sse' ||
    value === 'local-command'
  ) {
    return value;
  }
  if (value === 'stdio') return 'local-command';
  return 'local-command';
}

/**
 * Type guard validating whether an unknown value is a supported MemoryCategory.
 */
export function isValidMemoryCategory(value: unknown): value is MemoryCategory {
  return (
    value === 'preference' ||
    value === 'fact' ||
    value === 'decision' ||
    value === 'workflow'
  );
}
