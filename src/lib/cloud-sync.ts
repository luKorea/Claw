/**
 * Claw 多设备端到端加密云同步引擎
 *
 * - 支持 WebDAV（坚果云 / Alist / Nextcloud / 群晖）与 S3 兼容存储（阿里云 OSS / R2 / MinIO）
 * - 客户端加密由 Rust 端以 PBKDF2-HMAC-SHA256 + AES-256-GCM 封装；口令与远端密码严格存本机凭据库（Keyring），绝不写入 localStorage
 * - 双向增量合并采用确定性 `updated_at` LWW + tombstone 墓碑防复活策略
 * - 安全铁律：仅当 `encryptEnabled && includeApiKeys && passphrase.trim().length >= 6` 时才允许在快照中包含 API Key
 */

import { conversationApi, messageApi } from '@/lib/db';
import {
  createCustomProvider,
  deleteCustomProvider,
  listCustomProviders,
  updateCustomProvider,
} from '@/lib/customProviders';
import {
  deleteApiKey,
  getApiKey,
  getApiKeyStatus,
  setApiKey,
  type ApiKeyProviderId,
} from '@/lib/keyring';
import { promptApi } from '@/lib/prompts';
import { isTauriRuntime, tauriInvoke } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';
import {
  deleteAgentProfile,
  deleteMemory,
  listAgentProfiles,
  listMemories,
  saveMemory,
  updateMemory,
  upsertAgentProfile,
} from '@/lib/workstation';
import { useAgentsStore } from '@/stores/agents';
import { useConversationsStore } from '@/stores/conversations';
import {
  useCustomProvidersStore,
  type CustomProvider,
} from '@/stores/customProviders';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore, type PromptPreset } from '@/stores/prompts';
import { useProviderKeysStore } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { Conversation, Message } from '@/types/conversation';
import {
  ALL_PROVIDER_IDS,
  isCustomProviderId,
  isStaticProviderId,
} from '@/types/providers';
import type {
  AgentProfile,
  CloudSyncProvider,
  MemoryEntry,
} from '@/types/workstation';

export const CLOUD_SYNC_SNAPSHOT_VERSION = 1 as const;
export const CLOUD_SYNC_MIN_PASSPHRASE_LENGTH = 6;
export const CLOUD_SYNC_DEFAULT_PATH = 'claw-sync/snapshot.json';
export const CLOUD_SYNC_DEFAULT_REGION = 'auto';

export const CLOUD_SYNC_REMOTE_SECRET_KEY = 'sync:remote-secret' as const;
export const CLOUD_SYNC_PASSPHRASE_KEY = 'sync:passphrase' as const;

export type CloudSyncSecretKey =
  | typeof CLOUD_SYNC_REMOTE_SECRET_KEY
  | typeof CLOUD_SYNC_PASSPHRASE_KEY;

export type CloudSyncEntityType =
  | 'conversations'
  | 'messages'
  | 'memories'
  | 'agents'
  | 'prompts'
  | 'customProviders';

const ALL_ENTITY_TYPES: readonly CloudSyncEntityType[] = [
  'conversations',
  'messages',
  'memories',
  'agents',
  'prompts',
  'customProviders',
] as const;

const WEB_SEARCH_KEY_IDS: readonly ApiKeyProviderId[] = [
  'web_search_tavily',
  'web_search_brave',
  'web_search_searxng',
  'web_search_duckduckgo',
] as const;

/** 本地同步元数据存储键（仅保存 deviceId、tombstone 与 ID 映射，绝不存储任何密钥/口令）。 */
const LOCAL_META_STORAGE_KEY = 'claw.cloud-sync.meta.v1';

export interface CloudSyncRemoteConfig {
  provider: CloudSyncProvider;
  endpoint: string;
  bucket?: string | null;
  region?: string | null;
  path: string;
  username: string;
  secret: string;
}

export interface CloudSyncFormState {
  provider: CloudSyncProvider;
  endpoint: string;
  bucket: string;
  region: string;
  path: string;
  username: string;
  remoteSecret?: string;
  passphrase?: string;
  encryptEnabled?: boolean;
  includeApiKeys?: boolean;
}

export interface CloudSyncTestResult {
  ok: boolean;
  latencyMs: number;
  remoteExists: boolean;
  message: string;
}

export interface CloudSyncPullResult {
  exists: boolean;
  encrypted: boolean;
  payloadJson: string | null;
  etag: string | null;
}

export interface CloudSyncPushResult {
  ok: boolean;
  encrypted: boolean;
  bytesWritten: number;
  etag: string | null;
}

export interface CloudSyncSecretStatus {
  hasRemoteSecret: boolean;
  hasPassphrase: boolean;
}

export interface CloudSyncSnapshot {
  version: 1;
  deviceId: string;
  exportedAt: number;
  conversations: Conversation[];
  messages: Message[];
  memories: MemoryEntry[];
  agents: AgentProfile[];
  prompts: PromptPreset[];
  customProviders: CustomProvider[];
  tombstones: Record<string, number>;
  /**
   * 仅当 `encryptEnabled === true && includeApiKeys === true && passphrase.trim().length >= 6`
   * 时才允许填充；任何未加密或口令不足场景下必须完全省略。
   */
  apiKeys?: Record<string, string>;
}

export interface CloudSyncSecurityPolicy {
  encryptEnabled: boolean;
  includeApiKeys: boolean;
  passphrase: string | null | undefined;
}

export interface CloudSyncMergeStats {
  conversationsAdded: number;
  conversationsUpdated: number;
  conversationsDeleted: number;
  messagesAdded: number;
  messagesUpdated: number;
  messagesDeleted: number;
  memoriesAdded: number;
  memoriesUpdated: number;
  memoriesDeleted: number;
  agentsAdded: number;
  agentsUpdated: number;
  agentsDeleted: number;
  promptsAdded: number;
  promptsUpdated: number;
  promptsDeleted: number;
  customProvidersAdded: number;
  customProvidersUpdated: number;
  customProvidersDeleted: number;
  apiKeysSynced: number;
}

export interface CloudSyncMergeResult {
  snapshot: CloudSyncSnapshot;
  stats: CloudSyncMergeStats;
  localWrites: {
    conversations: Conversation[];
    messages: Message[];
    memories: MemoryEntry[];
    agents: AgentProfile[];
    prompts: PromptPreset[];
    customProviders: CustomProvider[];
    apiKeys: Record<string, string>;
  };
  localDeletes: {
    conversations: string[];
    messages: string[];
    memories: string[];
    agents: string[];
    prompts: string[];
    customProviders: string[];
  };
}

export interface CloudSyncRunSummary {
  ok: boolean;
  syncedAt: number;
  encrypted: boolean;
  remoteExisted: boolean;
  bytesWritten: number;
  etag: string | null;
  stats: CloudSyncMergeStats;
  statusMessage: string;
  mergedCounts: {
    conversations: number;
    messages: number;
    memories: number;
    agents: number;
    prompts: number;
    customProviders: number;
    apiKeys: number;
  };
}

interface LocalCloudSyncMeta {
  deviceId: string;
  tombstones: Record<string, number>;
  lastSyncedIds: Record<CloudSyncEntityType, string[]>;
  canonicalToLocal: Record<string, string>;
  localToCanonical: Record<string, string>;
}

let syncInFlight: Promise<CloudSyncRunSummary> | null = null;

function asKeyringSecretId(key: CloudSyncSecretKey): ApiKeyProviderId {
  // Rust settings.rs validate_provider 允许 `sync:[a-z0-9_-]{2,48}` 命名空间密钥
  return key as unknown as ApiKeyProviderId;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 构造统一的墓碑键：`{entityType}:{id}`。 */
export function makeTombstoneKey(
  entityType: CloudSyncEntityType,
  id: string,
): string {
  return `${entityType}:${id}`;
}

/** 判断某 Key ID 是否允许纳入加密态云同步（严禁同步 `sync:*` 自身凭据）。 */
export function isSyncableApiKeyId(id: string): boolean {
  if (!id || id.startsWith('sync:')) return false;
  if (isStaticProviderId(id)) return true;
  if (isCustomProviderId(id)) return true;
  return /^web_search_[A-Za-z0-9_-]+$/.test(id);
}

/**
 * 安全铁律校验：仅当端到端加密已启用、用户显式勾选同步 API Key、且口令长度不少于 6 位时，
 * 才允许在云同步快照中携带 `apiKeys`。
 */
export function canIncludeApiKeysInSync(
  policy: CloudSyncSecurityPolicy,
): boolean {
  return (
    policy.encryptEnabled === true &&
    policy.includeApiKeys === true &&
    typeof policy.passphrase === 'string' &&
    policy.passphrase.trim().length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH
  );
}

function sanitizeApiKeysMap(
  raw: Record<string, string> | undefined,
): Record<string, string> {
  if (!raw || !isObject(raw)) return {};
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isSyncableApiKeyId(key)) continue;
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    cleaned[key] = trimmed;
  }
  return cleaned;
}

/**
 * 推送前强制脱敏裁剪快照：若不满足安全铁律，物理剥离 `apiKeys` 字段（绝不留空对象）。
 */
export function prepareSnapshotForPush(
  snapshot: CloudSyncSnapshot,
  policy: CloudSyncSecurityPolicy,
): CloudSyncSnapshot {
  const base: CloudSyncSnapshot = {
    version: CLOUD_SYNC_SNAPSHOT_VERSION,
    deviceId: snapshot.deviceId,
    exportedAt: snapshot.exportedAt,
    conversations: [...snapshot.conversations],
    messages: [...snapshot.messages],
    memories: [...snapshot.memories],
    agents: [...snapshot.agents],
    prompts: [...snapshot.prompts],
    customProviders: [...snapshot.customProviders],
    tombstones: { ...snapshot.tombstones },
  };

  if (!canIncludeApiKeysInSync(policy)) {
    return base;
  }

  const sanitizedKeys = sanitizeApiKeysMap(snapshot.apiKeys);
  if (Object.keys(sanitizedKeys).length > 0) {
    base.apiKeys = sanitizedKeys;
  }
  return base;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

function isDeepEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

function mergeTombstones(
  local: Readonly<Record<string, number>> | undefined,
  remote: Readonly<Record<string, number>> | undefined,
): Record<string, number> {
  const merged: Record<string, number> = {};
  const apply = (source: Readonly<Record<string, number>> | undefined) => {
    if (!source) return;
    for (const [key, ts] of Object.entries(source)) {
      if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
      const existing = merged[key];
      if (existing === undefined || ts > existing) {
        merged[key] = ts;
      }
    }
  };
  apply(local);
  apply(remote);
  return merged;
}

interface EntityMergeOutput<T> {
  items: T[];
  writes: T[];
  deletes: string[];
  added: number;
  updated: number;
  deleted: number;
}

function mergeEntityCollection<T extends { id: string }>(
  entityType: CloudSyncEntityType,
  localItems: readonly T[],
  remoteItems: readonly T[],
  tombstones: Readonly<Record<string, number>>,
  getTimestamp: (item: T) => number,
  sortComparator: (a: T, b: T) => number,
  filterSurviving?: (item: T) => boolean,
): EntityMergeOutput<T> {
  const localMap = new Map<string, T>();
  for (const item of localItems) {
    if (!item?.id) continue;
    const prev = localMap.get(item.id);
    if (!prev || getTimestamp(item) >= getTimestamp(prev)) {
      localMap.set(item.id, item);
    }
  }

  const remoteMap = new Map<string, T>();
  for (const item of remoteItems) {
    if (!item?.id) continue;
    const prev = remoteMap.get(item.id);
    if (!prev || getTimestamp(item) >= getTimestamp(prev)) {
      remoteMap.set(item.id, item);
    }
  }

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  const items: T[] = [];
  const writes: T[] = [];
  const deletes: string[] = [];
  let added = 0;
  let updated = 0;
  let deleted = 0;

  for (const id of allIds) {
    const localItem = localMap.get(id);
    const remoteItem = remoteMap.get(id);
    const tombTs = tombstones[makeTombstoneKey(entityType, id)];

    const localTs = localItem ? getTimestamp(localItem) : -Infinity;
    const remoteTs = remoteItem ? getTimestamp(remoteItem) : -Infinity;

    const localKilled =
      localItem !== undefined && tombTs !== undefined && tombTs >= localTs;
    const remoteKilled =
      remoteItem !== undefined && tombTs !== undefined && tombTs >= remoteTs;

    const liveLocal = localKilled ? undefined : localItem;
    const liveRemote = remoteKilled ? undefined : remoteItem;

    let winner: T | undefined;
    let source: 'local' | 'remote' | 'none' = 'none';

    if (liveLocal && liveRemote) {
      if (remoteTs > localTs) {
        winner = liveRemote;
        source = 'remote';
      } else if (localTs > remoteTs) {
        winner = liveLocal;
        source = 'local';
      } else if (isDeepEqual(liveLocal, liveRemote)) {
        winner = liveLocal;
        source = 'local';
      } else {
        // 相同时间戳但内容不同：确定性以远端为准，保证多端收敛一致
        winner = liveRemote;
        source = 'remote';
      }
    } else if (liveRemote) {
      winner = liveRemote;
      source = 'remote';
    } else if (liveLocal) {
      winner = liveLocal;
      source = 'local';
    }

    if (winner && filterSurviving && !filterSurviving(winner)) {
      winner = undefined;
      source = 'none';
    }

    if (!winner) {
      if (localItem && localKilled) {
        deletes.push(id);
        deleted += 1;
      }
      continue;
    }

    items.push(winner);

    if (source === 'remote') {
      if (!localItem) {
        writes.push(winner);
        added += 1;
      } else if (!isDeepEqual(localItem, winner)) {
        writes.push(winner);
        updated += 1;
      }
    }
  }

  items.sort(sortComparator);
  writes.sort(sortComparator);
  deletes.sort((a, b) => a.localeCompare(b));

  return { items, writes, deletes, added, updated, deleted };
}

/**
 * 纯函数、确定性双向增量合并器。
 *
 * 规则：
 * 1. 合并两侧 `tombstones`，同一 `{entityType}:{id}` 保留最新删除时间戳；
 * 2. 若条目时间戳 `<= tombstone`，保持删除态（防止已删条目在多端同步时复活）；
 * 3. 同 ID 冲突取 `updated_at` / `updatedAt` 更大者（相等且内容不同时确定性取远端）；
 * 4. 仅保留存活会话内的消息，并按消息 ID 合并；
 * 5. 若传入安全策略 `policy`，严格校验 `canIncludeApiKeysInSync(policy)`，不满足时强制剔除 `apiKeys`。
 */
export function mergeCloudSyncSnapshots(
  local: CloudSyncSnapshot,
  remote: CloudSyncSnapshot,
  policy?: CloudSyncSecurityPolicy,
): CloudSyncMergeResult {
  const mergedTombstones = mergeTombstones(local.tombstones, remote.tombstones);

  const conversationsMerge = mergeEntityCollection(
    'conversations',
    local.conversations,
    remote.conversations,
    mergedTombstones,
    (c) => c.updated_at || c.created_at || 0,
    (a, b) =>
      b.updated_at - a.updated_at ||
      b.created_at - a.created_at ||
      a.id.localeCompare(b.id),
  );

  const survivingConversationIds = new Set(
    conversationsMerge.items.map((c) => c.id),
  );

  const messagesMerge = mergeEntityCollection(
    'messages',
    local.messages,
    remote.messages,
    mergedTombstones,
    (m) => m.created_at || 0,
    (a, b) =>
      a.conversation_id.localeCompare(b.conversation_id) ||
      a.created_at - b.created_at ||
      a.id.localeCompare(b.id),
    (m) => survivingConversationIds.has(m.conversation_id),
  );

  const memoriesMerge = mergeEntityCollection(
    'memories',
    local.memories,
    remote.memories,
    mergedTombstones,
    (m) => m.updatedAt || m.createdAt || 0,
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      b.createdAt - a.createdAt ||
      a.id.localeCompare(b.id),
  );

  const agentsMerge = mergeEntityCollection(
    'agents',
    local.agents,
    remote.agents,
    mergedTombstones,
    (a) => a.updatedAt || a.createdAt || 0,
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      b.createdAt - a.createdAt ||
      a.id.localeCompare(b.id),
  );

  const promptsMerge = mergeEntityCollection(
    'prompts',
    local.prompts,
    remote.prompts,
    mergedTombstones,
    (p) => p.created_at || 0,
    (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
  );

  const customProvidersMerge = mergeEntityCollection(
    'customProviders',
    local.customProviders,
    remote.customProviders,
    mergedTombstones,
    (p) => p.updatedAt || p.createdAt || 0,
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );

  const allowApiKeys = Boolean(policy && canIncludeApiKeysInSync(policy));
  const mergedApiKeys: Record<string, string> = {};
  const apiKeyWrites: Record<string, string> = {};

  if (allowApiKeys) {
    const localKeys = sanitizeApiKeysMap(local.apiKeys);
    const remoteKeys = sanitizeApiKeysMap(remote.apiKeys);
    const allKeyIds = new Set([
      ...Object.keys(localKeys),
      ...Object.keys(remoteKeys),
    ]);
    const remoteIsNewer = remote.exportedAt > local.exportedAt;

    for (const keyId of allKeyIds) {
      const localVal = localKeys[keyId];
      const remoteVal = remoteKeys[keyId];
      if (localVal && remoteVal) {
        if (localVal === remoteVal) {
          mergedApiKeys[keyId] = localVal;
        } else if (remoteIsNewer) {
          mergedApiKeys[keyId] = remoteVal;
          apiKeyWrites[keyId] = remoteVal;
        } else {
          mergedApiKeys[keyId] = localVal;
        }
      } else if (remoteVal) {
        mergedApiKeys[keyId] = remoteVal;
        apiKeyWrites[keyId] = remoteVal;
      } else if (localVal) {
        mergedApiKeys[keyId] = localVal;
      }
    }
  }

  const exportedAt = Math.max(local.exportedAt, remote.exportedAt, now());
  const snapshot: CloudSyncSnapshot = {
    version: CLOUD_SYNC_SNAPSHOT_VERSION,
    deviceId: local.deviceId,
    exportedAt,
    conversations: conversationsMerge.items,
    messages: messagesMerge.items,
    memories: memoriesMerge.items,
    agents: agentsMerge.items,
    prompts: promptsMerge.items,
    customProviders: customProvidersMerge.items,
    tombstones: mergedTombstones,
    ...(allowApiKeys && Object.keys(mergedApiKeys).length > 0
      ? { apiKeys: mergedApiKeys }
      : {}),
  };

  return {
    snapshot,
    stats: {
      conversationsAdded: conversationsMerge.added,
      conversationsUpdated: conversationsMerge.updated,
      conversationsDeleted: conversationsMerge.deleted,
      messagesAdded: messagesMerge.added,
      messagesUpdated: messagesMerge.updated,
      messagesDeleted: messagesMerge.deleted,
      memoriesAdded: memoriesMerge.added,
      memoriesUpdated: memoriesMerge.updated,
      memoriesDeleted: memoriesMerge.deleted,
      agentsAdded: agentsMerge.added,
      agentsUpdated: agentsMerge.updated,
      agentsDeleted: agentsMerge.deleted,
      promptsAdded: promptsMerge.added,
      promptsUpdated: promptsMerge.updated,
      promptsDeleted: promptsMerge.deleted,
      customProvidersAdded: customProvidersMerge.added,
      customProvidersUpdated: customProvidersMerge.updated,
      customProvidersDeleted: customProvidersMerge.deleted,
      apiKeysSynced: Object.keys(apiKeyWrites).length,
    },
    localWrites: {
      conversations: conversationsMerge.writes,
      messages: messagesMerge.writes,
      memories: memoriesMerge.writes,
      agents: agentsMerge.writes,
      prompts: promptsMerge.writes,
      customProviders: customProvidersMerge.writes,
      apiKeys: apiKeyWrites,
    },
    localDeletes: {
      conversations: conversationsMerge.deletes,
      messages: messagesMerge.deletes,
      memories: memoriesMerge.deletes,
      agents: agentsMerge.deletes,
      prompts: promptsMerge.deletes,
      customProviders: customProvidersMerge.deletes,
    },
  };
}

function emptyLastSyncedIds(): Record<CloudSyncEntityType, string[]> {
  return {
    conversations: [],
    messages: [],
    memories: [],
    agents: [],
    prompts: [],
    customProviders: [],
  };
}

function readLocalSyncMeta(): LocalCloudSyncMeta {
  const fallback: LocalCloudSyncMeta = {
    deviceId: `dev_${uuid()}`,
    tombstones: {},
    lastSyncedIds: emptyLastSyncedIds(),
    canonicalToLocal: {},
    localToCanonical: {},
  };

  if (typeof localStorage === 'undefined') {
    return fallback;
  }

  try {
    const raw = localStorage.getItem(LOCAL_META_STORAGE_KEY);
    if (!raw) {
      localStorage.setItem(LOCAL_META_STORAGE_KEY, JSON.stringify(fallback));
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) return fallback;

    const deviceId =
      typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
        ? parsed.deviceId.trim()
        : fallback.deviceId;
    const tombstones = mergeTombstones(
      isObject(parsed.tombstones)
        ? (parsed.tombstones as Record<string, number>)
        : undefined,
      undefined,
    );

    const lastSyncedIds = emptyLastSyncedIds();
    if (isObject(parsed.lastSyncedIds)) {
      for (const entityType of ALL_ENTITY_TYPES) {
        const list = parsed.lastSyncedIds[entityType];
        if (Array.isArray(list)) {
          lastSyncedIds[entityType] = list.filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          );
        }
      }
    }

    const canonicalToLocal: Record<string, string> = {};
    if (isObject(parsed.canonicalToLocal)) {
      for (const [k, v] of Object.entries(parsed.canonicalToLocal)) {
        if (typeof v === 'string' && v) canonicalToLocal[k] = v;
      }
    }

    const localToCanonical: Record<string, string> = {};
    if (isObject(parsed.localToCanonical)) {
      for (const [k, v] of Object.entries(parsed.localToCanonical)) {
        if (typeof v === 'string' && v) localToCanonical[k] = v;
      }
    }

    return {
      deviceId,
      tombstones,
      lastSyncedIds,
      canonicalToLocal,
      localToCanonical,
    };
  } catch {
    return fallback;
  }
}

function writeLocalSyncMeta(meta: LocalCloudSyncMeta): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // 忽略存储空间不足等非致命异常
  }
}

function mapKey(entityType: CloudSyncEntityType, id: string): string {
  return `${entityType}:${id}`;
}

function toCanonicalId(
  meta: LocalCloudSyncMeta,
  entityType: CloudSyncEntityType,
  localId: string,
): string {
  return meta.localToCanonical[mapKey(entityType, localId)] ?? localId;
}

function toLocalId(
  meta: LocalCloudSyncMeta,
  entityType: CloudSyncEntityType,
  canonicalId: string,
): string {
  return meta.canonicalToLocal[mapKey(entityType, canonicalId)] ?? canonicalId;
}

function registerIdMapping(
  meta: LocalCloudSyncMeta,
  entityType: CloudSyncEntityType,
  canonicalId: string,
  localId: string,
): void {
  meta.canonicalToLocal[mapKey(entityType, canonicalId)] = localId;
  meta.localToCanonical[mapKey(entityType, localId)] = canonicalId;
}

function removeIdMapping(
  meta: LocalCloudSyncMeta,
  entityType: CloudSyncEntityType,
  canonicalId: string,
  localId: string,
): void {
  delete meta.canonicalToLocal[mapKey(entityType, canonicalId)];
  delete meta.localToCanonical[mapKey(entityType, localId)];
}

async function readStoredSecret(
  key: CloudSyncSecretKey,
): Promise<string | null> {
  try {
    const value = await getApiKey(asKeyringSecretId(key));
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

/** 将云同步密码 / 加密口令写入本机安全凭据库（Keyring），绝不写入 localStorage。 */
export async function saveCloudSyncSecrets(input: {
  remoteSecret?: string;
  passphrase?: string;
}): Promise<void> {
  if (input.remoteSecret !== undefined) {
    const trimmed = input.remoteSecret.trim();
    if (trimmed) {
      await setApiKey(asKeyringSecretId(CLOUD_SYNC_REMOTE_SECRET_KEY), trimmed);
    } else {
      await deleteApiKey(asKeyringSecretId(CLOUD_SYNC_REMOTE_SECRET_KEY));
    }
  }

  if (input.passphrase !== undefined) {
    const trimmed = input.passphrase.trim();
    if (!trimmed) {
      await deleteApiKey(asKeyringSecretId(CLOUD_SYNC_PASSPHRASE_KEY));
    } else if (trimmed.length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH) {
      throw new Error(
        `端到端加密口令至少需要 ${CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位字符`,
      );
    } else {
      await setApiKey(asKeyringSecretId(CLOUD_SYNC_PASSPHRASE_KEY), trimmed);
    }
  }
}

/** 查询云同步远端密码与客户端加密口令是否已安全存入 Keyring。 */
export async function getCloudSyncSecretStatus(): Promise<CloudSyncSecretStatus> {
  const [remoteRes, passRes] = await Promise.allSettled([
    getApiKeyStatus(asKeyringSecretId(CLOUD_SYNC_REMOTE_SECRET_KEY)),
    getApiKeyStatus(asKeyringSecretId(CLOUD_SYNC_PASSPHRASE_KEY)),
  ]);

  const hasRemoteSecret =
    remoteRes.status === 'fulfilled' && Boolean(remoteRes.value?.configured);
  const hasPassphrase =
    passRes.status === 'fulfilled' && Boolean(passRes.value?.configured);

  return { hasRemoteSecret, hasPassphrase };
}

function validateEndpointUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('请先填写云同步服务地址（Endpoint URL）');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('云同步服务地址格式无效，请填写完整的 http:// 或 https:// 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('云同步服务地址仅支持 http:// 或 https:// 协议');
  }
  return trimmed;
}

function normalizeRemotePath(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/^\/+/, '');
  return trimmed || CLOUD_SYNC_DEFAULT_PATH;
}

interface ResolvedSyncRuntime {
  config: CloudSyncRemoteConfig;
  encryptEnabled: boolean;
  includeApiKeys: boolean;
  passphrase: string | null;
}

async function resolveSyncRuntime(
  override?: Partial<CloudSyncFormState>,
  options?: { requirePassphraseIfEncrypted?: boolean },
): Promise<ResolvedSyncRuntime> {
  const s = useSettingsStore.getState();

  const provider: CloudSyncProvider =
    override?.provider ?? s.cloudSyncProvider ?? 'webdav';
  const endpoint = validateEndpointUrl(
    override?.endpoint ?? s.cloudSyncEndpoint ?? '',
  );
  const bucketRaw = (override?.bucket ?? s.cloudSyncBucket ?? '').trim();
  const regionRaw = (
    override?.region ??
    s.cloudSyncRegion ??
    CLOUD_SYNC_DEFAULT_REGION
  ).trim();
  const path = normalizeRemotePath(override?.path ?? s.cloudSyncPath);
  const username = (override?.username ?? s.cloudSyncUsername ?? '').trim();

  if (provider === 's3') {
    if (!bucketRaw) {
      throw new Error('S3 兼容模式必须填写 Bucket 名称');
    }
    if (!username) {
      throw new Error('S3 兼容模式必须填写 Access Key ID');
    }
  }

  const secret =
    override?.remoteSecret?.trim() ||
    (await readStoredSecret(CLOUD_SYNC_REMOTE_SECRET_KEY)) ||
    '';

  if (!secret) {
    throw new Error(
      provider === 's3'
        ? '请先输入并保存 Secret Access Key'
        : '请先输入并保存 WebDAV 应用密码',
    );
  }

  const encryptEnabled =
    override?.encryptEnabled ?? s.cloudSyncEncryptEnabled ?? true;
  const includeApiKeys =
    override?.includeApiKeys ?? s.cloudSyncIncludeApiKeys ?? false;

  let passphrase: string | null = null;
  if (encryptEnabled) {
    const resolvedPass =
      override?.passphrase?.trim() ||
      (await readStoredSecret(CLOUD_SYNC_PASSPHRASE_KEY)) ||
      '';
    if (options?.requirePassphraseIfEncrypted) {
      if (resolvedPass.length < CLOUD_SYNC_MIN_PASSPHRASE_LENGTH) {
        throw new Error(
          `已开启端到端加密，请先设置至少 ${CLOUD_SYNC_MIN_PASSPHRASE_LENGTH} 位加密口令后再同步`,
        );
      }
    }
    passphrase =
      resolvedPass.length >= CLOUD_SYNC_MIN_PASSPHRASE_LENGTH
        ? resolvedPass
        : null;
  }

  const config: CloudSyncRemoteConfig = {
    provider,
    endpoint,
    bucket: provider === 's3' ? bucketRaw : null,
    region: provider === 's3' ? regionRaw || CLOUD_SYNC_DEFAULT_REGION : null,
    path,
    username,
    secret,
  };

  return {
    config,
    encryptEnabled,
    includeApiKeys,
    passphrase,
  };
}

/** 测试 WebDAV 或 S3 兼容存储连通性（支持直接传入未保存的表单草稿覆盖）。 */
export async function testCloudSyncConnection(
  override?: Partial<CloudSyncFormState>,
): Promise<CloudSyncTestResult> {
  const { config } = await resolveSyncRuntime(override, {
    requirePassphraseIfEncrypted: false,
  });
  return tauriInvoke<CloudSyncTestResult>('cloud_sync_test', { config });
}

function parseRemoteSnapshot(payloadJson: string): CloudSyncSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    throw new Error('云端快照 JSON 解析失败，文件可能已损坏');
  }
  if (!isObject(parsed) || parsed.version !== CLOUD_SYNC_SNAPSHOT_VERSION) {
    throw new Error('云端快照格式无效或版本不兼容');
  }

  const rawApiKeys = isObject(parsed.apiKeys)
    ? sanitizeApiKeysMap(parsed.apiKeys as Record<string, string>)
    : undefined;

  return {
    version: CLOUD_SYNC_SNAPSHOT_VERSION,
    deviceId:
      typeof parsed.deviceId === 'string' && parsed.deviceId
        ? parsed.deviceId
        : 'remote',
    exportedAt:
      typeof parsed.exportedAt === 'number' && Number.isFinite(parsed.exportedAt)
        ? parsed.exportedAt
        : 0,
    conversations: Array.isArray(parsed.conversations)
      ? (parsed.conversations as Conversation[])
      : [],
    messages: Array.isArray(parsed.messages)
      ? (parsed.messages as Message[])
      : [],
    memories: Array.isArray(parsed.memories)
      ? (parsed.memories as MemoryEntry[])
      : [],
    agents: Array.isArray(parsed.agents)
      ? (parsed.agents as AgentProfile[])
      : [],
    prompts: Array.isArray(parsed.prompts)
      ? (parsed.prompts as PromptPreset[])
      : [],
    customProviders: Array.isArray(parsed.customProviders)
      ? (parsed.customProviders as CustomProvider[])
      : [],
    tombstones: mergeTombstones(
      isObject(parsed.tombstones)
        ? (parsed.tombstones as Record<string, number>)
        : undefined,
      undefined,
    ),
    ...(rawApiKeys && Object.keys(rawApiKeys).length > 0
      ? { apiKeys: rawApiKeys }
      : {}),
  };
}

interface LocalCollectedData {
  snapshot: CloudSyncSnapshot;
  localConversationsByCanonical: Map<string, Conversation>;
  localMemoriesByCanonical: Map<string, MemoryEntry>;
  localAgentsById: Map<string, AgentProfile>;
  localPromptsByCanonical: Map<string, PromptPreset>;
  localProvidersById: Map<string, CustomProvider>;
}

async function collectLocalSnapshot(
  meta: LocalCloudSyncMeta,
  policy: CloudSyncSecurityPolicy,
): Promise<LocalCollectedData> {
  const [
    rawConversations,
    rawMemories,
    rawAgents,
    rawPrompts,
    rawCustomProviders,
  ] = await Promise.all([
    conversationApi.list().catch(() => [] as Conversation[]),
    listMemories(null).catch(() => [] as MemoryEntry[]),
    listAgentProfiles().catch(() => [] as AgentProfile[]),
    promptApi.list().catch(() => [] as PromptPreset[]),
    listCustomProviders().catch(() => [] as CustomProvider[]),
  ]);

  const conversationsList = Array.isArray(rawConversations)
    ? rawConversations
    : [];
  const memoriesList = Array.isArray(rawMemories) ? rawMemories : [];
  const agentsList = (Array.isArray(rawAgents) ? rawAgents : []).filter(
    (a) => !a.builtin,
  );
  const promptsList = (Array.isArray(rawPrompts) ? rawPrompts : []).filter(
    (p) => p.builtin !== 1,
  );
  const customProvidersList = Array.isArray(rawCustomProviders)
    ? rawCustomProviders
    : [];

  const localConversationsByCanonical = new Map<string, Conversation>();
  const canonicalConversations: Conversation[] = [];
  const canonicalMessages: Message[] = [];

  for (const conv of conversationsList) {
    const canonicalConvId = toCanonicalId(meta, 'conversations', conv.id);
    localConversationsByCanonical.set(canonicalConvId, conv);
    canonicalConversations.push({ ...conv, id: canonicalConvId });

    const msgs = await messageApi.list(conv.id).catch(() => [] as Message[]);
    for (const msg of Array.isArray(msgs) ? msgs : []) {
      canonicalMessages.push({
        ...msg,
        conversation_id: canonicalConvId,
      });
    }
  }

  const localMemoriesByCanonical = new Map<string, MemoryEntry>();
  const canonicalMemories: MemoryEntry[] = memoriesList.map((mem) => {
    const canonicalId = toCanonicalId(meta, 'memories', mem.id);
    localMemoriesByCanonical.set(canonicalId, mem);
    return { ...mem, id: canonicalId };
  });

  const localAgentsById = new Map<string, AgentProfile>();
  for (const agent of agentsList) {
    localAgentsById.set(agent.id, agent);
  }

  const localPromptsByCanonical = new Map<string, PromptPreset>();
  const canonicalPrompts: PromptPreset[] = promptsList.map((prompt) => {
    const canonicalId = toCanonicalId(meta, 'prompts', prompt.id);
    localPromptsByCanonical.set(canonicalId, prompt);
    return { ...prompt, id: canonicalId };
  });

  const localProvidersById = new Map<string, CustomProvider>();
  for (const provider of customProvidersList) {
    localProvidersById.set(provider.id, provider);
  }

  // 检测自上次同步以来本机删除的条目并写入 tombstone，避免从云端复活
  const currentIdSets: Record<CloudSyncEntityType, Set<string>> = {
    conversations: new Set(canonicalConversations.map((c) => c.id)),
    messages: new Set(canonicalMessages.map((m) => m.id)),
    memories: new Set(canonicalMemories.map((m) => m.id)),
    agents: new Set(agentsList.map((a) => a.id)),
    prompts: new Set(canonicalPrompts.map((p) => p.id)),
    customProviders: new Set(customProvidersList.map((p) => p.id)),
  };

  const detectedAt = now();
  for (const entityType of ALL_ENTITY_TYPES) {
    for (const prevId of meta.lastSyncedIds[entityType]) {
      if (!currentIdSets[entityType].has(prevId)) {
        const key = makeTombstoneKey(entityType, prevId);
        if (!meta.tombstones[key]) {
          meta.tombstones[key] = detectedAt;
        }
      }
    }
  }

  let apiKeys: Record<string, string> | undefined;
  if (canIncludeApiKeysInSync(policy)) {
    const candidateKeyIds: ApiKeyProviderId[] = [
      ...ALL_PROVIDER_IDS,
      ...customProvidersList.map((p) => p.id),
      ...WEB_SEARCH_KEY_IDS,
    ];
    const collectedKeys: Record<string, string> = {};
    for (const keyId of candidateKeyIds) {
      if (!isSyncableApiKeyId(keyId)) continue;
      try {
        const value = await getApiKey(keyId);
        if (typeof value === 'string' && value.trim()) {
          collectedKeys[keyId] = value.trim();
        }
      } catch {
        // 未配置的密钥跳过即可
      }
    }
    if (Object.keys(collectedKeys).length > 0) {
      apiKeys = collectedKeys;
    }
  }

  const snapshot: CloudSyncSnapshot = {
    version: CLOUD_SYNC_SNAPSHOT_VERSION,
    deviceId: meta.deviceId,
    exportedAt: now(),
    conversations: canonicalConversations,
    messages: canonicalMessages,
    memories: canonicalMemories,
    agents: agentsList,
    prompts: canonicalPrompts,
    customProviders: customProvidersList,
    tombstones: { ...meta.tombstones },
    ...(apiKeys ? { apiKeys } : {}),
  };

  return {
    snapshot,
    localConversationsByCanonical,
    localMemoriesByCanonical,
    localAgentsById,
    localPromptsByCanonical,
    localProvidersById,
  };
}

async function applyMergeDeltaToLocal(
  mergeResult: CloudSyncMergeResult,
  collected: LocalCollectedData,
  meta: LocalCloudSyncMeta,
  policy: CloudSyncSecurityPolicy,
): Promise<void> {
  const { localWrites, localDeletes } = mergeResult;

  // 1. Custom Providers（优先落地，保证后续会话模型引用有效）
  for (const id of localDeletes.customProviders) {
    if (isCustomProviderId(id)) {
      await deleteCustomProvider(id).catch(() => undefined);
    }
  }
  for (const provider of localWrites.customProviders) {
    if (!isCustomProviderId(provider.id)) continue;
    const existing = collected.localProvidersById.get(provider.id);
    if (existing) {
      await updateCustomProvider(provider.id, {
        name: provider.name,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        modelIds: [...provider.modelIds],
        selectedModelId: provider.selectedModelId,
        enabled: provider.enabled,
        supportsThinking: provider.supportsThinking,
        supportsTools: provider.supportsTools,
        streamMode: provider.streamMode,
      });
    } else {
      await createCustomProvider({
        id: provider.id,
        name: provider.name,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        modelIds: [...provider.modelIds],
        selectedModelId: provider.selectedModelId,
        supportsThinking: provider.supportsThinking,
        supportsTools: provider.supportsTools,
        streamMode: provider.streamMode,
      });
      if (!provider.enabled) {
        await updateCustomProvider(provider.id, { enabled: false });
      }
    }
  }

  // 2. Conversations
  for (const canonicalId of localDeletes.conversations) {
    const existing = collected.localConversationsByCanonical.get(canonicalId);
    const localId = existing?.id ?? toLocalId(meta, 'conversations', canonicalId);
    await conversationApi.remove(localId).catch(() => undefined);
    removeIdMapping(meta, 'conversations', canonicalId, localId);
  }
  for (const conv of localWrites.conversations) {
    const existing = collected.localConversationsByCanonical.get(conv.id);
    if (existing) {
      await conversationApi.update({
        id: existing.id,
        title: conv.title,
        model: conv.model,
        system_prompt: conv.system_prompt,
        thinking_enabled: Boolean(conv.thinking_enabled),
        thinking_budget: conv.thinking_budget,
        workspace_id: conv.workspace_id,
        agent_profile_id: conv.agent_profile_id,
        approval_mode: conv.approval_mode,
        pinned: Boolean(conv.pinned),
        tags: conv.tags,
      });
    } else {
      const created = await conversationApi.create({
        title: conv.title,
        model: conv.model,
        system_prompt: conv.system_prompt,
        thinking_enabled: Boolean(conv.thinking_enabled),
        thinking_budget: conv.thinking_budget,
        workspace_id: conv.workspace_id,
        agent_profile_id: conv.agent_profile_id,
        approval_mode: conv.approval_mode,
        pinned: Boolean(conv.pinned),
        tags: conv.tags,
      });
      if (created?.id) {
        registerIdMapping(meta, 'conversations', conv.id, created.id);
        collected.localConversationsByCanonical.set(conv.id, created);
      }
    }
  }

  // 3. Messages（按存活会话映射到本机 conversation_id，消息本身保留规范 UUID）
  for (const msgId of localDeletes.messages) {
    await messageApi.remove(msgId).catch(() => undefined);
  }
  for (const msg of localWrites.messages) {
    const localConv = collected.localConversationsByCanonical.get(
      msg.conversation_id,
    );
    const targetConvId =
      localConv?.id ?? toLocalId(meta, 'conversations', msg.conversation_id);
    await messageApi.save({
      id: msg.id,
      conversation_id: targetConvId,
      parent_id: msg.parent_id,
      role: msg.role,
      content: msg.content,
      thinking: msg.thinking,
      tool_calls: msg.tool_calls,
      tool_results: msg.tool_results,
      attachments: msg.attachments,
      model: msg.model,
      usage: msg.usage,
    });
  }

  // 4. Memories
  for (const canonicalId of localDeletes.memories) {
    const existing = collected.localMemoriesByCanonical.get(canonicalId);
    const localId = existing?.id ?? toLocalId(meta, 'memories', canonicalId);
    await deleteMemory(localId).catch(() => undefined);
    removeIdMapping(meta, 'memories', canonicalId, localId);
  }
  for (const mem of localWrites.memories) {
    const existing = collected.localMemoriesByCanonical.get(mem.id);
    if (existing) {
      await updateMemory({
        id: existing.id,
        scope: mem.scope,
        workspaceId: mem.workspaceId,
        category: mem.category,
        content: mem.content,
        enabled: mem.enabled,
        pinned: mem.pinned,
      });
    } else {
      const created = await saveMemory({
        scope: mem.scope,
        workspaceId: mem.workspaceId,
        category: mem.category,
        content: mem.content,
        sourceConversationId: mem.sourceConversationId,
        enabled: mem.enabled,
        pinned: mem.pinned,
      });
      if (created?.id) {
        registerIdMapping(meta, 'memories', mem.id, created.id);
        collected.localMemoriesByCanonical.set(mem.id, created);
      }
    }
  }

  // 5. Agents（跳过内置角色）
  for (const id of localDeletes.agents) {
    const existing = collected.localAgentsById.get(id);
    if (existing?.builtin) continue;
    await deleteAgentProfile(id).catch(() => undefined);
  }
  for (const agent of localWrites.agents) {
    if (agent.builtin) continue;
    await upsertAgentProfile({
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar,
      description: agent.description,
      model: agent.model ?? null,
      thinkingBudget: agent.thinkingBudget ?? null,
      systemPrompt: agent.systemPrompt,
      enabledTools: [...agent.enabledTools],
      mcpServerIds: [...agent.mcpServerIds],
      skillNames: [...agent.skillNames],
      kbIds: [...agent.kbIds],
      builtin: false,
    });
  }

  // 6. Prompts（跳过内置提示词）
  for (const canonicalId of localDeletes.prompts) {
    const existing = collected.localPromptsByCanonical.get(canonicalId);
    if (existing?.builtin === 1) continue;
    const localId = existing?.id ?? toLocalId(meta, 'prompts', canonicalId);
    await promptApi.remove(localId).catch(() => undefined);
    removeIdMapping(meta, 'prompts', canonicalId, localId);
  }
  for (const prompt of localWrites.prompts) {
    if (prompt.builtin === 1) continue;
    const existing = collected.localPromptsByCanonical.get(prompt.id);
    if (existing) {
      await promptApi.update({
        id: existing.id,
        name: prompt.name,
        content: prompt.content,
      });
    } else {
      const created = await promptApi.create({
        name: prompt.name,
        content: prompt.content,
        builtin: false,
      });
      if (created?.id) {
        registerIdMapping(meta, 'prompts', prompt.id, created.id);
        collected.localPromptsByCanonical.set(prompt.id, created);
      }
    }
  }

  // 7. API Keys（仅在严格满足加密安全铁律时写入 Keyring）
  if (canIncludeApiKeysInSync(policy)) {
    for (const [providerId, secretVal] of Object.entries(localWrites.apiKeys)) {
      if (!isSyncableApiKeyId(providerId) || !secretVal.trim()) continue;
      await setApiKey(providerId as ApiKeyProviderId, secretVal.trim());
    }
  }

  // 8. 刷新前端 Zustand Stores（静默容错）
  await Promise.allSettled([
    conversationApi.list().then((list) => {
      if (Array.isArray(list)) {
        useConversationsStore.getState().setList(list);
      }
    }),
    promptApi.list().then((list) => {
      if (Array.isArray(list)) {
        usePromptsStore.getState().setList(list);
      }
    }),
    useMemoriesStore.getState().hydrate(undefined, { force: true }),
    useAgentsStore.getState().hydrate({ force: true }),
    useCustomProvidersStore.getState().hydrate({ force: true }),
    ...(Object.keys(localWrites.apiKeys).length > 0
      ? [useProviderKeysStore.getState().refreshAll({ force: true })]
      : []),
  ]);
}

function buildStatusMessage(
  stats: CloudSyncMergeStats,
  snapshot: CloudSyncSnapshot,
  remoteExisted: boolean,
): {
  statusMessage: string;
  mergedCounts: CloudSyncRunSummary['mergedCounts'];
} {
  const mergedCounts = {
    conversations: stats.conversationsAdded + stats.conversationsUpdated,
    messages: stats.messagesAdded + stats.messagesUpdated,
    memories: stats.memoriesAdded + stats.memoriesUpdated,
    agents: stats.agentsAdded + stats.agentsUpdated,
    prompts: stats.promptsAdded + stats.promptsUpdated,
    customProviders: stats.customProvidersAdded + stats.customProvidersUpdated,
    apiKeys: stats.apiKeysSynced,
  };

  const totalDeleted =
    stats.conversationsDeleted +
    stats.messagesDeleted +
    stats.memoriesDeleted +
    stats.agentsDeleted +
    stats.promptsDeleted +
    stats.customProvidersDeleted;

  const parts: string[] = [];
  if (mergedCounts.conversations > 0) {
    parts.push(`${mergedCounts.conversations} 条会话`);
  }
  if (mergedCounts.messages > 0) {
    parts.push(`${mergedCounts.messages} 条消息`);
  }
  if (mergedCounts.memories > 0) {
    parts.push(`${mergedCounts.memories} 条记忆`);
  }
  if (mergedCounts.agents > 0) {
    parts.push(`${mergedCounts.agents} 个 Agent`);
  }
  if (mergedCounts.prompts > 0) {
    parts.push(`${mergedCounts.prompts} 条提示词`);
  }
  if (mergedCounts.customProviders > 0) {
    parts.push(`${mergedCounts.customProviders} 个自定义服务商`);
  }
  if (mergedCounts.apiKeys > 0) {
    parts.push(`${mergedCounts.apiKeys} 项 API Key`);
  }

  let statusMessage: string;
  if (parts.length > 0) {
    statusMessage =
      totalDeleted > 0
        ? `已同步：合并 ${parts.join('、')}，清理 ${totalDeleted} 项已删除记录`
        : `已同步：合并 ${parts.join('、')}`;
  } else if (totalDeleted > 0) {
    statusMessage = `已同步：清理 ${totalDeleted} 项远端已删除记录`;
  } else if (!remoteExisted) {
    statusMessage = `已首次上传云端快照（${snapshot.conversations.length} 条会话、${snapshot.messages.length} 条消息、${snapshot.memories.length} 条记忆）`;
  } else {
    statusMessage = `已同步：本地与云端已是最新（${snapshot.conversations.length} 条会话、${snapshot.messages.length} 条消息）`;
  }

  return { statusMessage, mergedCounts };
}

async function runBidirectionalCloudSyncInternal(
  override?: Partial<CloudSyncFormState>,
): Promise<CloudSyncRunSummary> {
  const runtime = await resolveSyncRuntime(override, {
    requirePassphraseIfEncrypted: true,
  });

  const securityPolicy: CloudSyncSecurityPolicy = {
    encryptEnabled: runtime.encryptEnabled,
    includeApiKeys: runtime.includeApiKeys,
    passphrase: runtime.passphrase,
  };

  // 1. 拉取远端快照
  const pullResult = await tauriInvoke<CloudSyncPullResult>('cloud_sync_pull', {
    config: runtime.config,
    passphrase: runtime.encryptEnabled ? runtime.passphrase : null,
  });

  if (pullResult.exists && pullResult.encrypted && !pullResult.payloadJson) {
    throw new Error('云端快照已加密，请开启端到端加密并输入正确的加密口令');
  }

  // 2. 收集本机数据与墓碑
  const meta = readLocalSyncMeta();
  const collected = await collectLocalSnapshot(meta, securityPolicy);

  // 3. 确定性合并
  const remoteSnapshot: CloudSyncSnapshot =
    pullResult.exists && pullResult.payloadJson
      ? parseRemoteSnapshot(pullResult.payloadJson)
      : {
          version: CLOUD_SYNC_SNAPSHOT_VERSION,
          deviceId: 'remote-empty',
          exportedAt: 0,
          conversations: [],
          messages: [],
          memories: [],
          agents: [],
          prompts: [],
          customProviders: [],
          tombstones: {},
        };

  const mergeResult = mergeCloudSyncSnapshots(
    collected.snapshot,
    remoteSnapshot,
    securityPolicy,
  );

  // 4. 应用远端增量到本地 SQLite 与 Store
  await applyMergeDeltaToLocal(mergeResult, collected, meta, securityPolicy);

  // 5. 推送合并后（且经安全铁律二次裁剪）的快照到远端
  const sanitizedForPush = prepareSnapshotForPush(
    mergeResult.snapshot,
    securityPolicy,
  );

  const pushResult = await tauriInvoke<CloudSyncPushResult>('cloud_sync_push', {
    config: runtime.config,
    payloadJson: JSON.stringify(sanitizedForPush),
    passphrase: runtime.encryptEnabled ? runtime.passphrase : null,
  });

  // 6. 持久化非敏感同步元数据（tombstones + lastSyncedIds + idMap）
  meta.tombstones = { ...sanitizedForPush.tombstones };
  meta.lastSyncedIds = {
    conversations: sanitizedForPush.conversations.map((c) => c.id),
    messages: sanitizedForPush.messages.map((m) => m.id),
    memories: sanitizedForPush.memories.map((m) => m.id),
    agents: sanitizedForPush.agents.map((a) => a.id),
    prompts: sanitizedForPush.prompts.map((p) => p.id),
    customProviders: sanitizedForPush.customProviders.map((p) => p.id),
  };
  writeLocalSyncMeta(meta);

  // 7. 更新 Settings Store 中的最近同步状态
  const syncedAt = now();
  const { statusMessage, mergedCounts } = buildStatusMessage(
    mergeResult.stats,
    sanitizedForPush,
    pullResult.exists,
  );

  useSettingsStore.getState().updateCloudSyncSettings({
    cloudSyncLastSyncedAt: syncedAt,
    cloudSyncLastStatus: statusMessage,
  });

  return {
    ok: Boolean(pushResult.ok),
    syncedAt,
    encrypted: Boolean(pushResult.encrypted),
    remoteExisted: Boolean(pullResult.exists),
    bytesWritten: pushResult.bytesWritten,
    etag: pushResult.etag ?? null,
    stats: mergeResult.stats,
    statusMessage,
    mergedCounts,
  };
}

/**
 * 执行一次完整的双向增量云同步（Pull -> Merge -> Apply Local -> Push），
 * 通过 in-flight 并发锁保证并发触发自动串行化/去重。
 */
export async function performBidirectionalCloudSync(
  override?: Partial<CloudSyncFormState>,
): Promise<CloudSyncRunSummary> {
  if (syncInFlight) {
    return syncInFlight;
  }

  const run = runBidirectionalCloudSyncInternal(override).finally(() => {
    if (syncInFlight === run) {
      syncInFlight = null;
    }
  });
  syncInFlight = run;
  return run;
}

/**
 * 供 `App.tsx` 启动与定时轮询调用的安全后台同步入口：
 * 未开启同步、非 Tauri 运行时、缺少地址或密钥时静默跳过，绝不抛出未捕获异常。
 */
export async function runCloudSyncIfEnabled(): Promise<void> {
  if (!isTauriRuntime()) return;

  const s = useSettingsStore.getState();
  if (!s.cloudSyncEnabled) return;
  if (!s.cloudSyncEndpoint.trim()) return;
  if (s.cloudSyncProvider === 's3' && !s.cloudSyncBucket.trim()) return;

  const secretStatus = await getCloudSyncSecretStatus();
  if (!secretStatus.hasRemoteSecret) return;
  if (s.cloudSyncEncryptEnabled && !secretStatus.hasPassphrase) return;

  try {
    await performBidirectionalCloudSync();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    useSettingsStore.getState().updateCloudSyncSettings({
      cloudSyncLastStatus: `自动同步失败：${message}`,
    });
  }
}

/** 仅供单元测试重置并发锁与本地同步元数据。 */
export function resetCloudSyncStateForTest(): void {
  syncInFlight = null;
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(LOCAL_META_STORAGE_KEY);
  }
}
