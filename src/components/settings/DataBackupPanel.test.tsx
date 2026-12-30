import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { DataBackupPanel } from '@/components/settings/DataBackupPanel';
import {
  CLOUD_SYNC_PASSPHRASE_KEY,
  CLOUD_SYNC_REMOTE_SECRET_KEY,
  resetCloudSyncStateForTest,
} from '@/lib/cloud-sync';
import { useAgentsStore } from '@/stores/agents';
import { useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { resetCustomProvidersStoreForTest } from '@/stores/customProviders';
import { useKnowledgeStore } from '@/stores/knowledge';
import { resetMcpServersStoreForTest } from '@/stores/mcpServers';
import { useMemoriesStore } from '@/stores/memories';
import { usePromptsStore } from '@/stores/prompts';
import { useSettingsStore } from '@/stores/settings';

const mockedInvoke = vi.mocked(invoke);

describe('DataBackupPanel — End-to-End Encrypted Cloud Sync UI', () => {
  beforeEach(() => {
    localStorage.clear();
    resetCloudSyncStateForTest();
    resetCustomProvidersStoreForTest();
    resetMcpServersStoreForTest();

    useAgentsStore.setState({ profiles: [], hydrated: true });
    useAutomationsStore.setState({ tasks: [], runs: [], hydrated: true });
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    useKnowledgeStore.setState({ knowledgeBases: [], hydrated: true });
    useMemoriesStore.setState({ memories: [], hydrated: true });
    usePromptsStore.setState({ list: [] });

    useSettingsStore.setState({
      cloudSyncEnabled: false,
      cloudSyncProvider: 'webdav',
      cloudSyncEndpoint: '',
      cloudSyncBucket: '',
      cloudSyncRegion: 'auto',
      cloudSyncPath: 'claw-sync/snapshot.json',
      cloudSyncUsername: '',
      cloudSyncAutoIntervalMins: 15,
      cloudSyncEncryptEnabled: true,
      cloudSyncIncludeApiKeys: false,
      cloudSyncLastSyncedAt: null,
      cloudSyncLastStatus: null,
    });

    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(async (command) => {
      if (command === 'get_api_key_status') {
        return { configured: false, preview: null, metadataKnown: true };
      }
      if (
        command === 'list_knowledge_bases' ||
        command === 'list_memories' ||
        command === 'list_custom_providers' ||
        command === 'list_mcp_servers' ||
        command === 'list_agent_profiles' ||
        command === 'list_automations' ||
        command === 'list_automation_runs' ||
        command === 'list_conversations' ||
        command === 'list_prompt_presets'
      ) {
        return [];
      }
      return undefined;
    });
  });

  it('渲染云同步卡片并支持在 WebDAV 与 S3 兼容协议间切换字段', async () => {
    render(<DataBackupPanel />);
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_api_key_status', {
        provider: CLOUD_SYNC_REMOTE_SECRET_KEY,
      });
    });

    expect(screen.getByTestId('cloud-sync-card')).toBeInTheDocument();
    expect(screen.getByText('多设备端到端加密云同步')).toBeInTheDocument();

    // 默认 WebDAV 模式字段
    expect(screen.getByLabelText('服务地址')).toBeInTheDocument();
    expect(screen.getByLabelText('用户名')).toBeInTheDocument();
    expect(screen.getByLabelText('应用密码')).toBeInTheDocument();
    expect(screen.getByLabelText('同步路径')).toBeInTheDocument();
    expect(screen.queryByLabelText('Bucket')).not.toBeInTheDocument();

    // 切到 S3 兼容
    fireEvent.click(screen.getByRole('tab', { name: /S3 兼容/ }));
    expect(useSettingsStore.getState().cloudSyncProvider).toBe('s3');
    expect(screen.getByLabelText('Endpoint URL')).toBeInTheDocument();
    expect(screen.getByLabelText('Bucket')).toBeInTheDocument();
    expect(screen.getByLabelText('Region')).toBeInTheDocument();
    expect(screen.getByLabelText('Access Key ID')).toBeInTheDocument();
    expect(screen.getByLabelText('Secret Access Key')).toBeInTheDocument();
    expect(screen.getByLabelText('对象路径')).toBeInTheDocument();

    // 原有本地备份区块完整保留
    expect(
      screen.getByRole('button', { name: '导出 JSON 备份' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '从 JSON 备份恢复' }),
    ).toBeInTheDocument();
  });

  it('未设置加密口令或关闭客户端加密时强制禁用「同步 API Key」并展示安全提示', async () => {
    render(<DataBackupPanel />);
    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('get_api_key_status', {
        provider: CLOUD_SYNC_PASSPHRASE_KEY,
      });
    });

    const encryptSwitch = screen.getByLabelText('端到端客户端加密（AES-256-GCM）');
    const includeKeysSwitch = screen.getByLabelText('同步 API Key（仅加密态允许）');

    // 默认开启加密，但尚未配置口令 -> 同步 API Key 禁用 + 显示安全提示
    expect(encryptSwitch).toHaveAttribute('data-state', 'checked');
    expect(includeKeysSwitch).toBeDisabled();
    expect(screen.getByTestId('cloud-sync-apikeys-guard-hint')).toBeInTheDocument();

    // 输入不足 6 位口令仍保持禁用
    const passInput = screen.getByLabelText('加密口令');
    fireEvent.change(passInput, { target: { value: '12345' } });
    expect(includeKeysSwitch).toBeDisabled();

    // 输入 6 位及以上口令后解锁并允许开启
    fireEvent.change(passInput, { target: { value: 'pass-2026' } });
    expect(includeKeysSwitch).not.toBeDisabled();
    fireEvent.click(includeKeysSwitch);
    expect(useSettingsStore.getState().cloudSyncIncludeApiKeys).toBe(true);

    // 关闭端到端加密 -> 同步 API Key 立即复位关闭并重新禁用
    fireEvent.click(encryptSwitch);
    expect(useSettingsStore.getState().cloudSyncEncryptEnabled).toBe(false);
    expect(useSettingsStore.getState().cloudSyncIncludeApiKeys).toBe(false);
    expect(includeKeysSwitch).toBeDisabled();
  });

  it('支持保存配置（密钥仅走 Keyring）、测试连接、切换自动同步与立即双向同步', async () => {
    const storedKeys = new Map<string, string>();
    const remoteSnapshot = {
      version: 1,
      deviceId: 'dev-mac-studio',
      exportedAt: 5000,
      conversations: [
        {
          id: 'conv-1',
          title: '架构评审',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: 10000,
          created_at: 4000,
          updated_at: 4000,
        },
      ],
      messages: [
        {
          id: 'msg-1',
          conversation_id: 'conv-1',
          parent_id: null,
          role: 'user',
          content: JSON.stringify([{ type: 'text', text: 'hello' }]),
          thinking: null,
          tool_calls: null,
          tool_results: null,
          model: 'claude-sonnet-4-6',
          usage: null,
          created_at: 4001,
        },
        {
          id: 'msg-2',
          conversation_id: 'conv-1',
          parent_id: 'msg-1',
          role: 'assistant',
          content: JSON.stringify([{ type: 'text', text: 'world' }]),
          thinking: null,
          tool_calls: null,
          tool_results: null,
          model: 'claude-sonnet-4-6',
          usage: null,
          created_at: 4002,
        },
      ],
      memories: [
        {
          id: 'mem-1',
          scope: 'global',
          category: 'preference',
          content: '输出中文工程报告',
          enabled: true,
          createdAt: 4100,
          updatedAt: 4100,
        },
      ],
      agents: [],
      prompts: [],
      customProviders: [],
      tombstones: {},
    };

    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'set_api_key') {
        const { provider, apiKey } = args as { provider: string; apiKey: string };
        storedKeys.set(provider, apiKey);
        return undefined;
      }
      if (command === 'get_api_key') {
        const { provider } = args as { provider: string };
        const val = storedKeys.get(provider);
        if (!val) throw new Error('missing');
        return val;
      }
      if (command === 'get_api_key_status') {
        const { provider } = args as { provider: string };
        const configured = storedKeys.has(provider);
        return {
          configured,
          preview: configured ? '…8888' : null,
          metadataKnown: true,
        };
      }
      if (command === 'cloud_sync_test') {
        return {
          ok: true,
          latencyMs: 118,
          remoteExists: true,
          message: 'WebDAV 207 Multi-Status',
        };
      }
      if (command === 'cloud_sync_pull') {
        return {
          exists: true,
          encrypted: true,
          payloadJson: JSON.stringify(remoteSnapshot),
          etag: '"e-1"',
        };
      }
      if (command === 'cloud_sync_push') {
        return {
          ok: true,
          encrypted: true,
          bytesWritten: 512,
          etag: '"e-2"',
        };
      }
      if (command === 'create_conversation') {
        return {
          ...remoteSnapshot.conversations[0],
          id: 'local-conv-1',
        };
      }
      if (command === 'save_message') {
        return (args as { input: unknown }).input;
      }
      if (command === 'save_memory') {
        return { ...remoteSnapshot.memories[0], id: 'local-mem-1' };
      }
      if (
        command === 'list_knowledge_bases' ||
        command === 'list_memories' ||
        command === 'list_custom_providers' ||
        command === 'list_mcp_servers' ||
        command === 'list_agent_profiles' ||
        command === 'list_automations' ||
        command === 'list_automation_runs' ||
        command === 'list_conversations' ||
        command === 'list_prompt_presets'
      ) {
        return [];
      }
      return undefined;
    });

    render(<DataBackupPanel />);

    // 填写 WebDAV 表单与加密口令
    fireEvent.change(screen.getByLabelText('服务地址'), {
      target: { value: 'https://dav.jianguoyun.com/dav/' },
    });
    fireEvent.change(screen.getByLabelText('用户名'), {
      target: { value: 'dev@claw.app' },
    });
    fireEvent.change(screen.getByLabelText('应用密码'), {
      target: { value: 'jianguoyun-app-secret' },
    });
    fireEvent.change(screen.getByLabelText('加密口令'), {
      target: { value: 'claw-e2e-2026' },
    });

    // 开启自动同步并选择 30 分钟
    fireEvent.click(screen.getByLabelText('启用自动同步'));
    fireEvent.click(screen.getByRole('button', { name: '30 分钟' }));
    expect(useSettingsStore.getState().cloudSyncEnabled).toBe(true);
    expect(useSettingsStore.getState().cloudSyncAutoIntervalMins).toBe(30);

    // 保存配置
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    await waitFor(() => {
      expect(storedKeys.get(CLOUD_SYNC_REMOTE_SECRET_KEY)).toBe(
        'jianguoyun-app-secret',
      );
      expect(storedKeys.get(CLOUD_SYNC_PASSPHRASE_KEY)).toBe('claw-e2e-2026');
    });

    expect(await screen.findByTestId('cloud-sync-secret-badge')).toHaveTextContent(
      '已配置',
    );
    expect(
      await screen.findByTestId('cloud-sync-passphrase-badge'),
    ).toHaveTextContent('已配置');

    // 验证 localStorage 中绝无明文密码与加密口令
    const persisted = JSON.stringify(localStorage);
    expect(persisted).not.toContain('jianguoyun-app-secret');
    expect(persisted).not.toContain('claw-e2e-2026');

    // 测试连接
    fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
    expect(
      await screen.findByTestId('cloud-sync-test-result'),
    ).toHaveTextContent(/连接正常 · 118ms · 云端已有同步快照/);

    // 立即同步
    fireEvent.click(screen.getByRole('button', { name: '立即同步' }));
    expect(await screen.findByTestId('cloud-sync-status')).toHaveTextContent(
      /已同步：合并 1 条会话、2 条消息、1 条记忆/,
    );
    expect(screen.getByTestId('cloud-sync-last-synced')).not.toHaveTextContent(
      '尚未同步',
    );
  });
});
