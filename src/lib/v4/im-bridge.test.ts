import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  deleteEventTrigger,
  deleteImChannel,
  getImPlatformSpec,
  listEventTriggers,
  listImApprovals,
  listImChannels,
  parseAllowedChatIds,
  resetImBridgeFallbackForTest,
  resolveImApproval,
  runEventTriggerNow,
  sendImMessage,
  startImChannel,
  stopImChannel,
  testImChannel,
  upsertEventTrigger,
  upsertImChannel,
  validateImChannelConfig,
} from '@/lib/v4/im-bridge';

const mockedInvoke = vi.mocked(invoke);

describe('lib/v4/im-bridge', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    resetImBridgeFallbackForTest();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  it('校验 5 大 IM 平台规范与 allowed_chat_ids 白名单解析', () => {
    expect(getImPlatformSpec('feishu').zeroServer).toBe(true);
    expect(getImPlatformSpec('wecom').zeroServer).toBe(false);
    expect(validateImChannelConfig('feishu', { appId: 'cli_1' })).toEqual({
      valid: false,
      missingFields: ['appSecret'],
    });
    expect(validateImChannelConfig('telegram', { botToken: '123:abc' }).valid).toBe(true);
    expect(parseAllowedChatIds('oc_1, oc_2\noc_1; oc_3')).toEqual(['oc_1', 'oc_2', 'oc_3']);
  });

  it('浏览器降级模式下完整支持 13 个 IM / Trigger / 幂等审批命令并持久化到 localStorage', async () => {
    setBrowserFallbackOverrideForTest(true);

    const initial = await listImChannels();
    expect(initial.length).toBeGreaterThanOrEqual(2);

    const created = await upsertImChannel({
      platform: 'discord',
      name: 'Discord Ops',
      config: { botToken: 'tok_discord_123' },
      allowedChatIds: ['chan_100'],
      enabled: true,
    });
    expect(created.platform).toBe('discord');

    const testRes = await testImChannel(created.id);
    expect(testRes.ok).toBe(true);

    const started = await startImChannel(created.id);
    expect(started.status).toBe('connected');

    // Allowed chat passes, non-whitelisted chat rejected
    const okMsg = await sendImMessage({
      channelId: created.id,
      chatId: 'chan_100',
      text: 'Mission complete',
    });
    expect(okMsg.ok).toBe(true);

    const blockedMsg = await sendImMessage({
      channelId: created.id,
      chatId: 'chan_evil',
      text: 'Spoof',
    });
    expect(blockedMsg.ok).toBe(false);
    expect(blockedMsg.message).toContain('白名单');

    const stopped = await stopImChannel(created.id);
    expect(stopped.status).toBe('stopped');
    expect(await deleteImChannel(created.id)).toBe(true);

    // Event triggers
    const trg = await upsertEventTrigger({
      name: 'API Changelog Watch',
      kind: 'web_diff',
      config: { url: 'https://example.com/changelog' },
      missionTemplateGoal: 'Analyze changelog diff',
      enabled: true,
    });
    const runRes = await runEventTriggerNow(trg.id);
    expect(runRes.fired).toBe(true);
    expect(runRes.newHash).toBeTruthy();
    expect((await listEventTriggers()).some((t) => t.id === trg.id)).toBe(true);
    expect(await deleteEventTrigger(trg.id)).toBe(true);

    // Idempotent mobile approvals
    const pending = await listImApprovals('pending');
    expect(pending.length).toBeGreaterThanOrEqual(1);
    const first = pending[0]!;
    const approved = await resolveImApproval(first.id, 'approved', 'phone-owner');
    expect(approved.status).toBe('approved');
    // Second conflicting call must remain idempotent
    const secondTry = await resolveImApproval(first.id, 'rejected', 'other');
    expect(secondTry.status).toBe('approved');
    expect(secondTry.resolvedBy).toBe('phone-owner');
  });

  it('Tauri IPC 模式与 Rust im_bridge.rs DTO 对齐', async () => {
    setBrowserFallbackOverrideForTest(false);

    mockedInvoke.mockResolvedValueOnce([
      {
        id: 'ch_1',
        platform: 'feishu',
        name: 'Feishu',
        configRedacted: { appId: 'cli_1' },
        configuredSecretKeys: ['appSecret'],
        allowedChatIds: ['oc_1'],
        enabled: true,
        status: 'connected',
        createdAt: 1,
        updatedAt: 2,
      },
    ]);
    const list = await listImChannels();
    expect(list[0]).toMatchObject({
      id: 'ch_1',
      hasSecrets: true,
      config: { appId: 'cli_1' },
    });

    mockedInvoke.mockResolvedValueOnce({
      id: 'ap_1',
      idempotencyKey: 'ik_1',
      title: 'Run shell',
      description: 'Need approval',
      riskLevel: 'high',
      status: 'approved',
      decidedBy: 'mobile',
      decidedAt: 99,
      createdAt: 1,
      updatedAt: 99,
    });
    const resolved = await resolveImApproval('ap_1', 'approved', 'mobile');
    expect(resolved.resolvedBy).toBe('mobile');
    expect(mockedInvoke).toHaveBeenCalledWith('resolve_im_approval', {
      input: { id: 'ap_1', decision: 'approved', decidedBy: 'mobile' },
    });
  });
});
