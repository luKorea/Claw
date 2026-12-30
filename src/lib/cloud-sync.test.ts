import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  CLOUD_SYNC_PASSPHRASE_KEY,
  CLOUD_SYNC_REMOTE_SECRET_KEY,
  canIncludeApiKeysInSync,
  getCloudSyncSecretStatus,
  makeTombstoneKey,
  mergeCloudSyncSnapshots,
  performBidirectionalCloudSync,
  prepareSnapshotForPush,
  resetCloudSyncStateForTest,
  runCloudSyncIfEnabled,
  saveCloudSyncSecrets,
  testCloudSyncConnection,
  type CloudSyncSnapshot,
} from '@/lib/cloud-sync';
import { useAgentsStore } from '@/stores/agents';
import { useConversationsStore } from '@/stores/conversations';
import {
  resetCustomProvidersStoreForTest,
  type CustomProvider,
} from '@/stores/customProviders';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore, type PromptPreset } from '@/stores/prompts';
import { resetProviderKeysStoreForTest } from '@/stores/providerKeys';
import { useSettingsStore } from '@/stores/settings';
import type { Conversation, Message } from '@/types/conversation';
import type { AgentProfile, MemoryEntry } from '@/types/workstation';

const mockedInvoke = vi.mocked(invoke);

function makeConv(overrides: Partial<Conversation> & { id: string }): Conversation {
  return {
    title: `Conv ${overrides.id}`,
    model: 'claude-sonnet-4-6',
    system_prompt: null,
    thinking_enabled: 0,
    thinking_budget: 10000,
    approval_mode: 'ask',
    pinned: 0,
    tags: null,
    created_at: 1000,
    updated_at: 1000,
    ...overrides,
  };
}

function makeMsg(
  overrides: Partial<Message> & { id: string; conversation_id: string },
): Message {
  return {
    parent_id: null,
    role: 'user',
    content: JSON.stringify([{ type: 'text', text: `msg ${overrides.id}` }]),
    thinking: null,
    tool_calls: null,
    tool_results: null,
    attachments: null,
    model: 'claude-sonnet-4-6',
    usage: null,
    created_at: 1000,
    ...overrides,
  };
}

function makeMemory(overrides: Partial<MemoryEntry> & { id: string }): MemoryEntry {
  return {
    scope: 'global',
    workspaceId: null,
    category: 'fact',
    content: `Memory ${overrides.id}`,
    sourceConversationId: null,
    enabled: true,
    pinned: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeAgent(overrides: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    name: `Agent ${overrides.id}`,
    avatar: '🤖',
    description: 'desc',
    model: 'claude-sonnet-4-6',
    thinkingBudget: null,
    systemPrompt: 'sys',
    enabledTools: [],
    mcpServerIds: [],
    skillNames: [],
    kbIds: [],
    builtin: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makePrompt(overrides: Partial<PromptPreset> & { id: string }): PromptPreset {
  return {
    name: `Prompt ${overrides.id}`,
    content: 'prompt content',
    builtin: 0,
    created_at: 1000,
    ...overrides,
  };
}

function makeCustomProvider(
  overrides: Partial<CustomProvider> & { id: CustomProvider['id'] },
): CustomProvider {
  return {
    name: `Provider ${overrides.id}`,
    protocol: 'openai-compatible',
    baseUrl: 'https://relay.example.com',
    modelIds: ['gpt-5'],
    selectedModelId: 'gpt-5',
    enabled: true,
    supportsThinking: true,
    supportsTools: true,
    streamMode: 'auto',
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<CloudSyncSnapshot> = {},
): CloudSyncSnapshot {
  return {
    version: 1,
    deviceId: 'dev-local',
    exportedAt: 2000,
    conversations: [],
    messages: [],
    memories: [],
    agents: [],
    prompts: [],
    customProviders: [],
    tombstones: {},
    ...overrides,
  };
}

describe('lib/cloud-sync — pure merge & security iron rule', () => {
  it('按 updated_at 确定性合并全 6 类实体，且在完全一致时保持零写入幂等', () => {
    const sharedProvider = makeCustomProvider({
      id: 'custom:relay_1',
      name: 'Old Relay',
      updatedAt: 1000,
    });
    const remoteNewerProvider = makeCustomProvider({
      id: 'custom:relay_1',
      name: 'New Relay',
      updatedAt: 3000,
    });

    const local = makeSnapshot({
      deviceId: 'dev-a',
      conversations: [
        makeConv({ id: 'c1', title: 'Local Newer', updated_at: 5000 }),
        makeConv({ id: 'c2', title: 'Local Stale', updated_at: 1000 }),
        makeConv({ id: 'c3', title: 'Local Only', updated_at: 2000 }),
      ],
      messages: [
        makeMsg({ id: 'm1', conversation_id: 'c1', created_at: 1000 }),
        makeMsg({ id: 'm2', conversation_id: 'c2', created_at: 1100 }),
      ],
      memories: [
        makeMemory({ id: 'mem1', content: 'Local Mem Newer', updatedAt: 4000 }),
      ],
      agents: [makeAgent({ id: 'a1', name: 'Local Agent', updatedAt: 1000 })],
      prompts: [makePrompt({ id: 'p1', name: 'Local Prompt', created_at: 1000 })],
      customProviders: [sharedProvider],
    });

    const remote = makeSnapshot({
      deviceId: 'dev-b',
      conversations: [
        makeConv({ id: 'c1', title: 'Remote Older', updated_at: 3000 }),
        makeConv({ id: 'c2', title: 'Remote Newer', updated_at: 4000 }),
        makeConv({ id: 'c4', title: 'Remote Only', updated_at: 2500 }),
      ],
      messages: [
        makeMsg({ id: 'm1', conversation_id: 'c1', created_at: 1000 }),
        makeMsg({ id: 'm3', conversation_id: 'c1', created_at: 1500 }),
        makeMsg({ id: 'm4', conversation_id: 'c4', created_at: 2600 }),
      ],
      memories: [
        makeMemory({ id: 'mem1', content: 'Remote Mem Older', updatedAt: 2000 }),
        makeMemory({ id: 'mem2', content: 'Remote Mem New', updatedAt: 4500 }),
      ],
      agents: [
        makeAgent({ id: 'a1', name: 'Remote Agent Newer', updatedAt: 3500 }),
        makeAgent({ id: 'a2', name: 'Remote Agent New', updatedAt: 3600 }),
      ],
      prompts: [
        makePrompt({ id: 'p1', name: 'Local Prompt', created_at: 1000 }),
        makePrompt({ id: 'p2', name: 'Remote Prompt New', created_at: 2200 }),
      ],
      customProviders: [remoteNewerProvider],
    });

    const merged = mergeCloudSyncSnapshots(local, remote);

    // Conversations: c1 keeps local newer, c2 updates to remote newer, c3 local only, c4 remote only
    expect(merged.snapshot.conversations.map((c) => [c.id, c.title])).toEqual([
      ['c1', 'Local Newer'],
      ['c2', 'Remote Newer'],
      ['c4', 'Remote Only'],
      ['c3', 'Local Only'],
    ]);
    expect(merged.stats.conversationsAdded).toBe(1);
    expect(merged.stats.conversationsUpdated).toBe(1);
    expect(merged.localWrites.conversations.map((c) => c.id)).toEqual([
      'c2',
      'c4',
    ]);

    // Messages merge cleanly by id inside surviving conversations
    expect(merged.snapshot.messages.map((m) => m.id)).toEqual([
      'm1',
      'm3',
      'm2',
      'm4',
    ]);
    expect(merged.stats.messagesAdded).toBe(2);
    expect(merged.stats.messagesUpdated).toBe(0);

    // Memories, Agents, Prompts, CustomProviders
    expect(merged.snapshot.memories.map((m) => [m.id, m.content])).toEqual([
      ['mem2', 'Remote Mem New'],
      ['mem1', 'Local Mem Newer'],
    ]);
    expect(merged.stats.memoriesAdded).toBe(1);
    expect(merged.stats.memoriesUpdated).toBe(0);

    expect(merged.snapshot.agents.map((a) => [a.id, a.name])).toEqual([
      ['a2', 'Remote Agent New'],
      ['a1', 'Remote Agent Newer'],
    ]);
    expect(merged.stats.agentsAdded).toBe(1);
    expect(merged.stats.agentsUpdated).toBe(1);

    expect(merged.snapshot.prompts.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(merged.stats.promptsAdded).toBe(1);
    expect(merged.stats.promptsUpdated).toBe(0);

    expect(merged.snapshot.customProviders[0]?.name).toBe('New Relay');
    expect(merged.stats.customProvidersUpdated).toBe(1);

    // Re-merging identical snapshot yields zero writes (idempotent)
    const secondPass = mergeCloudSyncSnapshots(merged.snapshot, merged.snapshot);
    expect(secondPass.localWrites.conversations).toHaveLength(0);
    expect(secondPass.localWrites.messages).toHaveLength(0);
    expect(secondPass.localWrites.memories).toHaveLength(0);
    expect(secondPass.localWrites.agents).toHaveLength(0);
    expect(secondPass.localWrites.prompts).toHaveLength(0);
    expect(secondPass.localWrites.customProviders).toHaveLength(0);
  });

  it('合并 tombstones 保留最新删除时间戳，阻止已删条目复活并剔除已删会话的孤儿消息', () => {
    const local = makeSnapshot({
      conversations: [
        makeConv({ id: 'c-keep', updated_at: 1000 }),
        makeConv({ id: 'c-remote-deleted', updated_at: 2000 }),
        makeConv({ id: 'c-reborn', updated_at: 5000 }),
      ],
      messages: [
        makeMsg({ id: 'm-keep', conversation_id: 'c-keep', created_at: 1000 }),
        makeMsg({
          id: 'm-of-deleted-conv',
          conversation_id: 'c-remote-deleted',
          created_at: 1500,
        }),
        makeMsg({
          id: 'm-local-deleted-stays-dead',
          conversation_id: 'c-keep',
          created_at: 1200,
        }),
      ],
      tombstones: {
        [makeTombstoneKey('conversations', 'c-local-deleted')]: 3000,
        [makeTombstoneKey('memories', 'mem-deleted')]: 2000,
        [makeTombstoneKey('messages', 'm-local-deleted-stays-dead')]: 2500,
      },
    });

    const remote = makeSnapshot({
      conversations: [
        makeConv({ id: 'c-keep', updated_at: 1000 }),
        makeConv({ id: 'c-local-deleted', updated_at: 2500 }), // older than local tombstone 3000 -> must NOT resurrect
      ],
      messages: [
        makeMsg({
          id: 'm-orphan-remote',
          conversation_id: 'c-local-deleted',
          created_at: 2500,
        }),
        makeMsg({
          id: 'm-local-deleted-stays-dead',
          conversation_id: 'c-keep',
          created_at: 1200,
        }),
      ],
      memories: [
        makeMemory({ id: 'mem-deleted', updatedAt: 2000 }), // equal to tombstone -> stays deleted
      ],
      tombstones: {
        [makeTombstoneKey('conversations', 'c-remote-deleted')]: 2500,
        [makeTombstoneKey('conversations', 'c-reborn')]: 3000, // older than local updated_at 5000 -> survives
        [makeTombstoneKey('memories', 'mem-deleted')]: 4000, // newer tombstone wins
      },
    });

    const merged = mergeCloudSyncSnapshots(local, remote);

    // Tombstone union keeps newest timestamp per key
    expect(merged.snapshot.tombstones).toEqual({
      'conversations:c-local-deleted': 3000,
      'conversations:c-remote-deleted': 2500,
      'conversations:c-reborn': 3000,
      'memories:mem-deleted': 4000,
      'messages:m-local-deleted-stays-dead': 2500,
    });

    // c-local-deleted did NOT resurrect; c-remote-deleted deleted locally; c-reborn survived
    expect(merged.snapshot.conversations.map((c) => c.id)).toEqual([
      'c-reborn',
      'c-keep',
    ]);
    expect(merged.localDeletes.conversations).toEqual(['c-remote-deleted']);
    expect(merged.stats.conversationsDeleted).toBe(1);

    // Orphan messages of deleted conversations and tombstoned messages are gone
    expect(merged.snapshot.messages.map((m) => m.id)).toEqual(['m-keep']);
    expect(merged.localDeletes.messages).toEqual([
      'm-local-deleted-stays-dead',
    ]);

    // Equal-timestamp tombstoned memory stayed deleted
    expect(merged.snapshot.memories).toHaveLength(0);
  });

  it('严格执行安全铁律：未开启加密、未勾选同步 API Key 或口令不足 6 位时绝不包含 apiKeys，且永远剥离 sync:* 密钥', () => {
    expect(
      canIncludeApiKeysInSync({
        encryptEnabled: false,
        includeApiKeys: true,
        passphrase: 'strong-passphrase',
      }),
    ).toBe(false);
    expect(
      canIncludeApiKeysInSync({
        encryptEnabled: true,
        includeApiKeys: false,
        passphrase: 'strong-passphrase',
      }),
    ).toBe(false);
    expect(
      canIncludeApiKeysInSync({
        encryptEnabled: true,
        includeApiKeys: true,
        passphrase: '12345',
      }),
    ).toBe(false);
    expect(
      canIncludeApiKeysInSync({
        encryptEnabled: true,
        includeApiKeys: true,
        passphrase: '  12345  ',
      }),
    ).toBe(false);
    expect(
      canIncludeApiKeysInSync({
        encryptEnabled: true,
        includeApiKeys: true,
        passphrase: 'secret-123',
      }),
    ).toBe(true);

    const local = makeSnapshot({
      exportedAt: 1000,
      apiKeys: {
        openai: 'sk-local-openai',
        'sync:remote-secret': 'MUST-NEVER-LEAK',
        'sync:passphrase': 'MUST-NEVER-LEAK-2',
      },
    });
    const remote = makeSnapshot({
      exportedAt: 2000,
      apiKeys: {
        anthropic: 'sk-ant-remote',
        'sync:passphrase': 'MUST-NEVER-LEAK-REMOTE',
      },
    });

    // Fail-closed when policy omitted
    expect(mergeCloudSyncSnapshots(local, remote).snapshot.apiKeys).toBeUndefined();

    // Encryption disabled -> stripped
    const noEncrypt = mergeCloudSyncSnapshots(local, remote, {
      encryptEnabled: false,
      includeApiKeys: true,
      passphrase: 'strong-passphrase',
    });
    expect(noEncrypt.snapshot.apiKeys).toBeUndefined();
    expect(noEncrypt.localWrites.apiKeys).toEqual({});

    // Short passphrase -> stripped
    const shortPass = mergeCloudSyncSnapshots(local, remote, {
      encryptEnabled: true,
      includeApiKeys: true,
      passphrase: '12345',
    });
    expect(shortPass.snapshot.apiKeys).toBeUndefined();
    expect(shortPass.localWrites.apiKeys).toEqual({});

    // IncludeApiKeys false -> stripped
    const optOut = mergeCloudSyncSnapshots(local, remote, {
      encryptEnabled: true,
      includeApiKeys: false,
      passphrase: 'strong-passphrase',
    });
    expect(optOut.snapshot.apiKeys).toBeUndefined();

    // Only valid encrypted + opted-in + >=6 char passphrase includes sanitized non-sync keys
    const allowed = mergeCloudSyncSnapshots(local, remote, {
      encryptEnabled: true,
      includeApiKeys: true,
      passphrase: 'strong-passphrase',
    });
    expect(allowed.snapshot.apiKeys).toEqual({
      openai: 'sk-local-openai',
      anthropic: 'sk-ant-remote',
    });
    expect(allowed.localWrites.apiKeys).toEqual({
      anthropic: 'sk-ant-remote',
    });

    // prepareSnapshotForPush also strips apiKeys if policy not met
    const pushedUnencrypted = prepareSnapshotForPush(allowed.snapshot, {
      encryptEnabled: false,
      includeApiKeys: true,
      passphrase: 'strong-passphrase',
    });
    expect('apiKeys' in pushedUnencrypted).toBe(false);
  });
});

describe('lib/cloud-sync — keyring secrets, IPC, bidirectional sync & concurrency', () => {
  const originalTauriInternals = (
    window as unknown as Record<string, unknown>
  ).__TAURI_INTERNALS__;

  beforeEach(() => {
    localStorage.clear();
    resetCloudSyncStateForTest();
    resetCustomProvidersStoreForTest();
    resetProviderKeysStoreForTest();
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    useMemoriesStore.setState({ memories: [], hydrated: false });
    useAgentsStore.setState({ profiles: [], hydrated: false });
    usePromptsStore.setState({ list: [] });
    useSettingsStore.setState({
      cloudSyncEnabled: false,
      cloudSyncProvider: 'webdav',
      cloudSyncEndpoint: 'https://dav.jianguoyun.com/dav/',
      cloudSyncBucket: '',
      cloudSyncRegion: 'auto',
      cloudSyncPath: 'claw-sync/snapshot.json',
      cloudSyncUsername: 'alice@example.com',
      cloudSyncAutoIntervalMins: 15,
      cloudSyncEncryptEnabled: true,
      cloudSyncIncludeApiKeys: false,
      cloudSyncLastSyncedAt: null,
      cloudSyncLastStatus: null,
    });
    mockedInvoke.mockReset();
  });

  afterEach(() => {
    if (originalTauriInternals === undefined) {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    } else {
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ =
        originalTauriInternals;
    }
  });

  it('saveCloudSyncSecrets 与 getCloudSyncSecretStatus 严格通过 Keyring 读写，绝不写入 localStorage', async () => {
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'set_api_key' || cmd === 'delete_api_key') return undefined;
      if (cmd === 'get_api_key_status') {
        const provider = (args as { provider: string }).provider;
        return {
          configured: provider === CLOUD_SYNC_REMOTE_SECRET_KEY,
          preview: provider === CLOUD_SYNC_REMOTE_SECRET_KEY ? '…9999' : null,
          metadataKnown: true,
        };
      }
      return undefined;
    });

    await saveCloudSyncSecrets({
      remoteSecret: 'app-pass-9999',
      passphrase: 'my-e2e-passphrase',
    });

    expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
      provider: CLOUD_SYNC_REMOTE_SECRET_KEY,
      apiKey: 'app-pass-9999',
    });
    expect(mockedInvoke).toHaveBeenCalledWith('set_api_key', {
      provider: CLOUD_SYNC_PASSPHRASE_KEY,
      apiKey: 'my-e2e-passphrase',
    });

    // Rejects short passphrase
    await expect(
      saveCloudSyncSecrets({ passphrase: '12345' }),
    ).rejects.toThrow(/至少需要 6 位/);

    // Empty string clears stored secret via delete_api_key
    await saveCloudSyncSecrets({ passphrase: '' });
    expect(mockedInvoke).toHaveBeenCalledWith('delete_api_key', {
      provider: CLOUD_SYNC_PASSPHRASE_KEY,
    });

    // localStorage MUST NEVER contain secret values
    const dumpedLocalStorage = JSON.stringify(localStorage);
    expect(dumpedLocalStorage).not.toContain('app-pass-9999');
    expect(dumpedLocalStorage).not.toContain('my-e2e-passphrase');

    const status = await getCloudSyncSecretStatus();
    expect(status).toEqual({ hasRemoteSecret: true, hasPassphrase: false });
  });

  it('testCloudSyncConnection 透传 WebDAV 与 S3 表单覆盖参数到 cloud_sync_test', async () => {
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'cloud_sync_test') {
        return {
          ok: true,
          latencyMs: 92,
          remoteExists: true,
          message: 'WebDAV OK',
        };
      }
      return undefined;
    });

    const res = await testCloudSyncConnection({
      provider: 's3',
      endpoint: 'https://r2.example.com',
      bucket: 'claw-bucket',
      region: 'auto',
      path: '/claw-sync/snapshot.json',
      username: 'AKIA_TEST',
      remoteSecret: 'SECRET_TEST',
    });

    expect(res).toEqual({
      ok: true,
      latencyMs: 92,
      remoteExists: true,
      message: 'WebDAV OK',
    });
    expect(mockedInvoke).toHaveBeenCalledWith('cloud_sync_test', {
      config: {
        provider: 's3',
        endpoint: 'https://r2.example.com',
        bucket: 'claw-bucket',
        region: 'auto',
        path: 'claw-sync/snapshot.json',
        username: 'AKIA_TEST',
        secret: 'SECRET_TEST',
      },
    });
  });

  it('performBidirectionalCloudSync 完成 Pull -> Merge -> Apply Local -> Push 并更新状态，且非加密态绝不推送 apiKeys', async () => {
    const remoteSnapshot = makeSnapshot({
      deviceId: 'dev-remote',
      exportedAt: 5000,
      conversations: [
        makeConv({ id: 'conv-remote', title: '远端对话', updated_at: 4000 }),
      ],
      messages: [
        makeMsg({
          id: 'msg-remote-1',
          conversation_id: 'conv-remote',
          created_at: 4001,
        }),
      ],
      memories: [
        makeMemory({
          id: 'mem-remote-1',
          content: '偏好使用 TypeScript 严格模式',
          updatedAt: 4100,
        }),
      ],
      apiKeys: {
        openai: 'sk-remote-should-be-ignored-when-opt-out',
      },
    });

    let pushedPayloadJson = '';
    let pushedPassphrase: string | null | undefined;

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key') {
        const provider = (args as { provider: string }).provider;
        if (provider === CLOUD_SYNC_REMOTE_SECRET_KEY) return 'dav-secret';
        if (provider === CLOUD_SYNC_PASSPHRASE_KEY) return 'passphrase-1234';
        if (provider === 'openai') return 'sk-local-openai';
        throw new Error('not found');
      }
      if (cmd === 'cloud_sync_pull') {
        return {
          exists: true,
          encrypted: true,
          payloadJson: JSON.stringify(remoteSnapshot),
          etag: '"etag-1"',
        };
      }
      if (cmd === 'list_conversations') return [];
      if (cmd === 'list_messages') return [];
      if (cmd === 'list_memories') return [];
      if (cmd === 'list_agent_profiles') return [];
      if (cmd === 'list_prompt_presets') return [];
      if (cmd === 'list_custom_providers') return [];
      if (cmd === 'create_conversation') {
        return makeConv({ id: 'local-conv-assigned', title: '远端对话' });
      }
      if (cmd === 'save_message') {
        return makeMsg({
          id: 'msg-remote-1',
          conversation_id: 'local-conv-assigned',
        });
      }
      if (cmd === 'save_memory') {
        return makeMemory({
          id: 'local-mem-assigned',
          content: '偏好使用 TypeScript 严格模式',
        });
      }
      if (cmd === 'cloud_sync_push') {
        const payload = args as {
          payloadJson: string;
          passphrase: string | null;
        };
        pushedPayloadJson = payload.payloadJson;
        pushedPassphrase = payload.passphrase;
        return {
          ok: true,
          encrypted: true,
          bytesWritten: payload.payloadJson.length,
          etag: '"etag-2"',
        };
      }
      return undefined;
    });

    const summary = await performBidirectionalCloudSync();

    expect(summary.ok).toBe(true);
    expect(summary.encrypted).toBe(true);
    expect(summary.mergedCounts.conversations).toBe(1);
    expect(summary.mergedCounts.messages).toBe(1);
    expect(summary.mergedCounts.memories).toBe(1);
    expect(summary.mergedCounts.apiKeys).toBe(0);
    expect(summary.statusMessage).toContain('1 条会话');
    expect(summary.statusMessage).toContain('1 条消息');
    expect(summary.statusMessage).toContain('1 条记忆');

    // Local DB writes used the newly assigned local conversation id for message foreign key
    expect(mockedInvoke).toHaveBeenCalledWith(
      'save_message',
      expect.objectContaining({
        input: expect.objectContaining({
          id: 'msg-remote-1',
          conversation_id: 'local-conv-assigned',
        }),
      }),
    );

    // Push payload passed passphrase, and because cloudSyncIncludeApiKeys is false, apiKeys is NOT present
    expect(pushedPassphrase).toBe('passphrase-1234');
    const pushedObj = JSON.parse(pushedPayloadJson) as CloudSyncSnapshot;
    expect('apiKeys' in pushedObj).toBe(false);

    // Settings store updated
    const s = useSettingsStore.getState();
    expect(s.cloudSyncLastSyncedAt).toBe(summary.syncedAt);
    expect(s.cloudSyncLastStatus).toBe(summary.statusMessage);
  });

  it('开启端到端加密且勾选同步 API Key（口令>=6位）时，安全同步服务商 Key 且绝不泄漏 sync:* 凭据', async () => {
    useSettingsStore.setState({
      cloudSyncEncryptEnabled: true,
      cloudSyncIncludeApiKeys: true,
    });

    const remoteSnapshot = makeSnapshot({
      deviceId: 'dev-remote',
      exportedAt: 6000,
      apiKeys: {
        anthropic: 'sk-ant-from-remote',
        'sync:passphrase': 'MUST-BE-IGNORED',
        'sync:remote-secret': 'MUST-BE-IGNORED-2',
      },
    });

    let pushedJson = '';
    const savedKeys: Array<{ provider: string; apiKey: string }> = [];

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key') {
        const provider = (args as { provider: string }).provider;
        if (provider === CLOUD_SYNC_REMOTE_SECRET_KEY) return 'dav-secret';
        if (provider === CLOUD_SYNC_PASSPHRASE_KEY) return 'passphrase-1234';
        if (provider === 'openai') return 'sk-openai-from-local';
        throw new Error('not configured');
      }
      if (cmd === 'set_api_key') {
        savedKeys.push(args as { provider: string; apiKey: string });
        return undefined;
      }
      if (cmd === 'list_api_key_statuses') {
        return {
          anthropic: { configured: true, preview: 'sk-…mote', metadataKnown: true },
          openai: { configured: true, preview: 'sk-…ocal', metadataKnown: true },
        };
      }
      if (cmd === 'cloud_sync_pull') {
        return {
          exists: true,
          encrypted: true,
          payloadJson: JSON.stringify(remoteSnapshot),
          etag: '"e1"',
        };
      }
      if (cmd === 'cloud_sync_push') {
        pushedJson = (args as { payloadJson: string }).payloadJson;
        return { ok: true, encrypted: true, bytesWritten: 256, etag: '"e2"' };
      }
      if (
        cmd === 'list_conversations' ||
        cmd === 'list_memories' ||
        cmd === 'list_agent_profiles' ||
        cmd === 'list_prompt_presets' ||
        cmd === 'list_custom_providers'
      ) {
        return [];
      }
      return undefined;
    });

    const summary = await performBidirectionalCloudSync();
    expect(summary.mergedCounts.apiKeys).toBe(1);
    expect(savedKeys).toEqual([
      { provider: 'anthropic', apiKey: 'sk-ant-from-remote' },
    ]);

    const pushed = JSON.parse(pushedJson) as CloudSyncSnapshot;
    expect(pushed.apiKeys).toEqual({
      openai: 'sk-openai-from-local',
      anthropic: 'sk-ant-from-remote',
    });
    expect(pushedJson).not.toContain('dav-secret');
    expect(pushedJson).not.toContain('passphrase-1234');
    expect(pushedJson).not.toContain('MUST-BE-IGNORED');
  });

  it('连续两次同步时自动识别本机删除并写入 tombstone，阻止已删会话从云端复活', async () => {
    let localConversations: Conversation[] = [
      makeConv({ id: 'conv-del', title: '稍后删除', updated_at: 1000 }),
    ];
    let remotePayload: string | null = null;
    let createConvCalls = 0;

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key') {
        const provider = (args as { provider: string }).provider;
        if (provider === CLOUD_SYNC_REMOTE_SECRET_KEY) return 'dav-secret';
        if (provider === CLOUD_SYNC_PASSPHRASE_KEY) return 'passphrase-1234';
        throw new Error('not found');
      }
      if (cmd === 'list_conversations') return localConversations;
      if (cmd === 'list_messages') return [];
      if (cmd === 'list_memories') return [];
      if (cmd === 'list_agent_profiles') return [];
      if (cmd === 'list_prompt_presets') return [];
      if (cmd === 'list_custom_providers') return [];
      if (cmd === 'create_conversation') {
        createConvCalls += 1;
        return makeConv({ id: 'should-not-create' });
      }
      if (cmd === 'cloud_sync_pull') {
        return remotePayload
          ? { exists: true, encrypted: true, payloadJson: remotePayload, etag: '"e1"' }
          : { exists: false, encrypted: false, payloadJson: null, etag: null };
      }
      if (cmd === 'cloud_sync_push') {
        remotePayload = (args as { payloadJson: string }).payloadJson;
        return { ok: true, encrypted: true, bytesWritten: 128, etag: '"e2"' };
      }
      return undefined;
    });

    // 第一次同步：把 conv-del 上传到云端并记录 lastSyncedIds
    await performBidirectionalCloudSync();
    expect(remotePayload).not.toBeNull();
    expect(
      (JSON.parse(remotePayload!) as CloudSyncSnapshot).conversations.map(
        (c) => c.id,
      ),
    ).toEqual(['conv-del']);

    // 用户在本机删除 conv-del，此时远端快照中仍保留 conv-del (updated_at: 1000)
    localConversations = [];

    // 第二次同步：自动为 conv-del 生成 tombstone，不复活、并把墓碑推到远端
    await performBidirectionalCloudSync();
    expect(createConvCalls).toBe(0);

    const secondPushed = JSON.parse(remotePayload!) as CloudSyncSnapshot;
    expect(secondPushed.conversations).toHaveLength(0);
    expect(secondPushed.tombstones['conversations:conv-del']).toBeGreaterThanOrEqual(
      1000,
    );
  });

  it('并发调用 performBidirectionalCloudSync 通过 in-flight 锁串行去重，只执行一次 pull 与 push', async () => {
    let pullCalls = 0;
    let pushCalls = 0;
    let resolvePull!: (value: unknown) => void;

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key') {
        const provider = (args as { provider: string }).provider;
        if (provider === CLOUD_SYNC_REMOTE_SECRET_KEY) return 'dav-secret';
        if (provider === CLOUD_SYNC_PASSPHRASE_KEY) return 'passphrase-1234';
        throw new Error('not found');
      }
      if (cmd === 'cloud_sync_pull') {
        pullCalls += 1;
        return new Promise((resolve) => {
          resolvePull = resolve;
        });
      }
      if (cmd === 'list_conversations') return [];
      if (cmd === 'list_messages') return [];
      if (cmd === 'list_memories') return [];
      if (cmd === 'list_agent_profiles') return [];
      if (cmd === 'list_prompt_presets') return [];
      if (cmd === 'list_custom_providers') return [];
      if (cmd === 'cloud_sync_push') {
        pushCalls += 1;
        return { ok: true, encrypted: true, bytesWritten: 128, etag: '"e1"' };
      }
      return undefined;
    });

    const p1 = performBidirectionalCloudSync();
    const p2 = performBidirectionalCloudSync();

    // Yield microtasks until pull starts
    await vi.waitFor(() => {
      expect(pullCalls).toBe(1);
    });

    resolvePull({ exists: false, encrypted: false, payloadJson: null, etag: null });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(pullCalls).toBe(1);
    expect(pushCalls).toBe(1);
  });

  it('runCloudSyncIfEnabled 在非 Tauri 环境、未启用或缺少凭据时安全空操作，启用且配置完整时自动执行', async () => {
    // 1. Not Tauri runtime -> no-op
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    useSettingsStore.setState({ cloudSyncEnabled: true });
    await runCloudSyncIfEnabled();
    expect(mockedInvoke).not.toHaveBeenCalled();

    // 2. Tauri runtime but disabled -> no-op
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    useSettingsStore.setState({ cloudSyncEnabled: false });
    await runCloudSyncIfEnabled();
    expect(mockedInvoke).not.toHaveBeenCalled();

    // 3. Tauri runtime + enabled + missing secrets -> no-op
    useSettingsStore.setState({ cloudSyncEnabled: true });
    mockedInvoke.mockResolvedValue({
      configured: false,
      preview: null,
      metadataKnown: true,
    });
    await runCloudSyncIfEnabled();
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'cloud_sync_pull',
      expect.anything(),
    );

    // 4. Tauri runtime + enabled + full secrets -> runs sync cleanly
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_api_key_status') {
        return { configured: true, preview: '…1234', metadataKnown: true };
      }
      if (cmd === 'get_api_key') {
        const provider = (args as { provider: string }).provider;
        if (provider === CLOUD_SYNC_REMOTE_SECRET_KEY) return 'dav-secret';
        if (provider === CLOUD_SYNC_PASSPHRASE_KEY) return 'passphrase-1234';
        throw new Error('not found');
      }
      if (cmd === 'cloud_sync_pull') {
        return { exists: false, encrypted: false, payloadJson: null, etag: null };
      }
      if (cmd === 'cloud_sync_push') {
        return { ok: true, encrypted: true, bytesWritten: 64, etag: '"e-auto"' };
      }
      if (
        cmd === 'list_conversations' ||
        cmd === 'list_memories' ||
        cmd === 'list_agent_profiles' ||
        cmd === 'list_prompt_presets' ||
        cmd === 'list_custom_providers'
      ) {
        return [];
      }
      return undefined;
    });

    await runCloudSyncIfEnabled();
    expect(mockedInvoke).toHaveBeenCalledWith(
      'cloud_sync_push',
      expect.objectContaining({ passphrase: 'passphrase-1234' }),
    );
  });
});
