import type * as providersModule from '@/lib/providers';

vi.mock('@/lib/providers', async () => {
  const actual = await vi.importActual<typeof providersModule>('@/lib/providers');
  return {
    ...actual,
    selectAdapter: vi.fn(),
  };
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import * as providers from '@/lib/providers';
import type { ProviderAdapter } from '@/lib/providers/types';
import { resetApprovalsStoreForTest, useApprovalsStore } from '@/stores/approvals';
import { resetArenaStoreForTest, useArenaStore } from '@/stores/arena';
import { computeActiveBranch, getSiblingInfo, useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import { resetWorkstationStoreForTest, useWorkstationStore } from '@/stores/workstation';
import type { ChatMessage } from '@/types/claude';

const mockedSelectAdapter = vi.mocked(providers.selectAdapter);
const mockedInvoke = vi.mocked(invoke);

function makeTextAdapter(id: ProviderAdapter['id'], reply: string): ProviderAdapter {
  return {
    id,
    baseUrl: '',
    capabilities: { thinking: true, tools: true, system: true },
    validateKey: () => ({ ok: true }),
    previewKey: () => '',
    async *stream() {
      yield { type: 'text_delta', text: reply };
      yield { type: 'usage', usage: { input_tokens: 100, output_tokens: 50 } };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
}

describe('Claw 2.0 stores: branching, approvals, arena', () => {
  beforeEach(() => {
    mockedSelectAdapter.mockReset();
    mockedInvoke.mockReset();
    useChatStore.getState().clear();
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    resetApprovalsStoreForTest();
    resetArenaStoreForTest();
    resetWorkstationStoreForTest();
  });

  describe('useChatStore conversation branching', () => {
    it('按 parentId 构建树分支并在兄弟节点间自由切换', () => {
      const u1: ChatMessage = {
        id: 'u1',
        parentId: null,
        role: 'user',
        content: [{ type: 'text', text: 'v1 prompt' }],
        createdAt: 1,
      };
      const a1: ChatMessage = {
        id: 'a1',
        parentId: 'u1',
        role: 'assistant',
        content: [{ type: 'text', text: 'answer 1' }],
        createdAt: 2,
      };
      const a2: ChatMessage = {
        id: 'a2',
        parentId: 'u1',
        role: 'assistant',
        content: [{ type: 'text', text: 'answer 2 (regenerated)' }],
        createdAt: 3,
      };

      useChatStore.getState().setConversation('c1', [u1, a1, a2]);

      // 默认选最新兄弟 a2
      expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['u1', 'a2']);
      expect(useChatStore.getState().getSiblings('a2')).toMatchObject({ index: 1, total: 2 });

      // 切换回 a1
      useChatStore.getState().switchBranch('a1');
      expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['u1', 'a1']);
      expect(getSiblingInfo(useChatStore.getState().allMessages, 'a1')).toMatchObject({
        index: 0,
        total: 2,
      });
    });

    it('平面旧消息（无 parentId）保持完整线性兼容', () => {
      const legacy: ChatMessage[] = [
        { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hi' }], createdAt: 1 },
        { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'hello' }], createdAt: 2 },
      ];
      expect(computeActiveBranch(legacy, {}).map((m) => m.id)).toEqual(['m1', 'm2']);
    });
  });

  describe('useApprovalsStore Promise queue & shell buffer', () => {
    it('requestApproval 挂起直到 resolveApproval，allow-session 自动放行后续请求', async () => {
      const p1 = useApprovalsStore.getState().requestApproval({
        id: 'apr_1',
        toolUseId: 'tu_1',
        toolName: 'run_shell',
        input: { command: 'ls' },
        risk: 'high',
        reason: 'shell',
        createdAt: 1,
      });

      expect(useApprovalsStore.getState().pending).toHaveLength(1);
      useApprovalsStore.getState().resolveApproval('apr_1', 'allow-session');

      await expect(p1).resolves.toBe('allow-session');
      expect(useApprovalsStore.getState().pending).toHaveLength(0);
      expect(useApprovalsStore.getState().sessionAllowedTools).toContain('run_shell');

      // 第二次同类工具自动放行，不进入 pending
      const decision2 = await useApprovalsStore.getState().requestApproval({
        id: 'apr_2',
        toolUseId: 'tu_2',
        toolName: 'run_shell',
        input: { command: 'pwd' },
        risk: 'high',
        reason: 'shell',
        createdAt: 2,
      });
      expect(decision2).toBe('allow-session');
      expect(useApprovalsStore.getState().pending).toHaveLength(0);
    });

    it('denyAllPending 释放全部阻塞中的审批 Promise', async () => {
      const p = useApprovalsStore.getState().requestApproval({
        id: 'apr_abort',
        toolUseId: 'tu_a',
        toolName: 'write_file',
        input: {},
        risk: 'medium',
        reason: 'write',
        createdAt: 1,
      });
      useApprovalsStore.getState().denyAllPending();
      await expect(p).resolves.toBe('deny');
      expect(useApprovalsStore.getState().pending).toHaveLength(0);
    });

    it('shellRuns 缓冲流式输出并在 finishShellRun 更新终态', () => {
      const store = useApprovalsStore.getState();
      store.startShellRun('sh_1', 'pnpm lint', '/ws');
      store.appendShellOutput({ runId: 'sh_1', stream: 'stdout', chunk: 'Checking...\n' });
      store.finishShellRun({
        runId: 'sh_1',
        command: 'pnpm lint',
        cwd: '/ws',
        exitCode: 0,
        stdout: 'Checking...\n',
        stderr: '',
        durationMs: 320,
        timedOut: false,
        cancelled: false,
      });

      const buf = useApprovalsStore.getState().shellRuns['sh_1'];
      expect(buf?.status).toBe('done');
      expect(buf?.output).toHaveLength(1);
      expect(buf?.durationMs).toBe(320);
    });
  });

  describe('useArenaStore parallel streaming & promote winner', () => {
    it('并行流式对比多个模型并支持 promoteWinnerToChat 提升为主会话', async () => {
      useArenaStore.getState().setModels(['claude-sonnet-4-6', 'gpt-5']);

      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'list_configured_providers') return ['anthropic', 'openai'];
        if (cmd === 'get_api_key') return 'sk-test-key';
        if (cmd === 'create_conversation') {
          return {
            id: 'conv_promoted',
            title: '对比 Rust 与 Go',
            model: 'claude-sonnet-4-6',
            system_prompt: null,
            thinking_enabled: 0,
            thinking_budget: null,
            created_at: 10,
            updated_at: 10,
          };
        }
        if (cmd === 'save_message') return {};
        return undefined;
      });

      mockedSelectAdapter.mockImplementation((provider) =>
        provider === 'anthropic'
          ? makeTextAdapter('anthropic', 'Claude 深度回答')
          : makeTextAdapter('openai', 'GPT-5 精炼回答'),
      );

      await useArenaStore.getState().runAll('对比 Rust 与 Go');

      const { columns, running } = useArenaStore.getState();
      expect(running).toBe(false);
      expect(columns[0]).toMatchObject({
        model: 'claude-sonnet-4-6',
        status: 'done',
        text: 'Claude 深度回答',
      });
      expect(columns[1]).toMatchObject({
        model: 'gpt-5',
        status: 'done',
        text: 'GPT-5 精炼回答',
      });
      expect(columns[0]?.estimatedCostUsd).toBeGreaterThan(0);

      useWorkstationStore.getState().setActiveNavView('arena');
      const promotedId = await useArenaStore.getState().promoteWinnerToChat(columns[0]!.id);
      expect(promotedId).toBe('conv_promoted');
      expect(useConversationsStore.getState().currentId).toBe('conv_promoted');
      expect(useChatStore.getState().messages).toHaveLength(2);
      expect(useWorkstationStore.getState().activeNavView).toBe('chat');
    });

    it('promoteWinnerToChat 拒绝空正文列，且 retryColumn 仅重跑目标失败列', async () => {
      useArenaStore.getState().setModels(['claude-sonnet-4-6', 'gpt-5']);
      useArenaStore.setState({
        prompt: '测试单列重试',
        columns: [
          {
            id: 'col_ok',
            model: 'claude-sonnet-4-6',
            status: 'done',
            text: '已有结果',
            thinking: '',
            usage: null,
            durationMs: 100,
            estimatedCostUsd: 0,
            error: null,
          },
          {
            id: 'col_err',
            model: 'gpt-5',
            status: 'error',
            text: '',
            thinking: '',
            usage: null,
            durationMs: 50,
            estimatedCostUsd: null,
            error: 'timeout',
          },
        ],
      });

      // 空正文列不允许采纳为主对话
      const rejected = await useArenaStore.getState().promoteWinnerToChat('col_err');
      expect(rejected).toBeNull();

      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'list_configured_providers') return ['anthropic', 'openai'];
        if (cmd === 'get_api_key') return 'sk-test-key';
        return undefined;
      });
      mockedSelectAdapter.mockImplementation(() => makeTextAdapter('openai', 'GPT-5 重试成功'));

      await useArenaStore.getState().retryColumn('col_err');
      const { columns } = useArenaStore.getState();
      expect(columns[0]?.text).toBe('已有结果');
      expect(columns[1]).toMatchObject({
        status: 'done',
        text: 'GPT-5 重试成功',
        error: null,
      });
    });
  });
});
