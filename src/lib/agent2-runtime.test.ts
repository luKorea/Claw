import type * as providersModule from '@/lib/providers';
import type * as executorModule from '@/lib/tools/executor';

vi.mock('@/lib/providers', async () => {
  const actual = await vi.importActual<typeof providersModule>('@/lib/providers');
  return {
    ...actual,
    selectAdapter: vi.fn(),
  };
});

vi.mock('@/lib/tools/executor', async () => {
  const actual = await vi.importActual<typeof executorModule>('@/lib/tools/executor');
  return {
    ...actual,
    executeTool: vi.fn(),
  };
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import {
  MAX_SUBAGENT_DEPTH,
  MAX_TOOL_ROUNDS,
  needsToolApproval,
  runChatTurn,
  type EngineEvent,
} from '@/lib/chat-engine';
import * as providers from '@/lib/providers';
import { toAnthropicMessages } from '@/lib/providers/anthropic';
import { buildCustomProviderRequestBody } from '@/lib/providers/custom';
import { chatMessageToAdapter } from '@/lib/providers/messages';
import { buildMiniMaxRequestBody } from '@/lib/providers/minimaxi';
import { toOAIMessages } from '@/lib/providers/openai-compatible';
import type { AdapterEvent, ProviderAdapter } from '@/lib/providers/types';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import * as executor from '@/lib/tools/executor';
import type { CustomProvider } from '@/stores/customProviders';
import type { ChatMessage } from '@/types/claude';

const mockedSelectAdapter = vi.mocked(providers.selectAdapter);
const mockedExecute = vi.mocked(executor.executeTool);
const mockedInvoke = vi.mocked(invoke);

async function collect(gen: AsyncGenerator<EngineEvent>): Promise<EngineEvent[]> {
  const out: EngineEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

function makeSequenceAdapter(rounds: AdapterEvent[][]): ProviderAdapter {
  let idx = 0;
  return {
    id: 'anthropic',
    baseUrl: '',
    capabilities: { thinking: true, tools: true, system: true },
    validateKey: () => ({ ok: true }),
    previewKey: () => '',
    async *stream() {
      const events = rounds[idx++] ?? [{ type: 'done', stopReason: 'end_turn' }];
      for (const e of events) yield e;
    },
  };
}

describe('Agent 2.0 runtime: approval gate, subagent, multimodal & toolbelt', () => {
  beforeEach(() => {
    mockedSelectAdapter.mockReset();
    mockedExecute.mockReset();
    mockedInvoke.mockReset();
  });

  describe('needsToolApproval policy matrix', () => {
    it('默认 MAX_TOOL_ROUNDS 升级为 25 且内置完整 27 工具带（含 8 个 CDP 浏览器工具 + 6 个 OS 桌面工具）', () => {
      expect(MAX_TOOL_ROUNDS).toBe(25);
      expect(BUILTIN_TOOLS.map((t) => t.name)).toEqual([
        'read_file',
        'list_dir',
        'write_file',
        'edit_file',
        'grep_search',
        'find_files',
        'run_shell',
        'web_fetch',
        'web_search',
        'kb_search',
        'memory_save',
        'create_artifact',
        'spawn_subagent',
        'browser_navigate',
        'browser_snapshot',
        'browser_click',
        'browser_type',
        'browser_scroll',
        'browser_screenshot',
        'browser_extract',
        'browser_close',
        'desktop_list_windows',
        'desktop_capture_screen',
        'desktop_ui_tree',
        'desktop_click',
        'desktop_type',
        'desktop_hotkey',
      ]);
    });

    it('只读工具在任何模式下自动放行，写/Shell 工具受模式严格门控', () => {
      expect(needsToolApproval('read_file', { path: '/a' }, 'read-only').action).toBe('allow');
      expect(needsToolApproval('kb_search', { query: 'x' }, 'ask').action).toBe('allow');
      expect(needsToolApproval('write_file', { path: '/ws/a' }, 'read-only').action).toBe('deny');
      expect(needsToolApproval('run_shell', { command: 'rm -rf' }, 'read-only').action).toBe('deny');
      expect(needsToolApproval('write_file', { path: '/ws/a' }, 'ask').action).toBe('ask');
      expect(
        needsToolApproval('write_file', { path: '/ws/a' }, 'ask', new Set(['write_file'])).action,
      ).toBe('allow');
      expect(
        needsToolApproval('edit_file', { path: '/ws/src/a.ts' }, 'workspace-auto', undefined, '/ws')
          .action,
      ).toBe('allow');
      expect(
        needsToolApproval('edit_file', { path: '/etc/hosts' }, 'workspace-auto', undefined, '/ws')
          .action,
      ).toBe('ask');
      expect(
        needsToolApproval('run_shell', { command: 'ls' }, 'workspace-auto', undefined, '/ws').action,
      ).toBe('ask');
      expect(needsToolApproval('run_shell', { command: 'ls' }, 'full-auto').action).toBe('allow');
      // OS Computer Use tools: read-only allow, mutating strictly guarded with high risk
      expect(needsToolApproval('desktop_list_windows', {}, 'read-only').action).toBe('allow');
      expect(needsToolApproval('desktop_click', { x: 10, y: 20 }, 'read-only')).toMatchObject({
        action: 'deny',
        risk: 'high',
      });
      expect(
        needsToolApproval('desktop_type', { text: 'hi' }, 'workspace-auto', undefined, '/ws'),
      ).toMatchObject({
        action: 'ask',
        risk: 'high',
      });
    });
  });

  describe('runChatTurn approval gate flow', () => {
    it('ask 模式下暂停等待审批，allow-session 在同轮第二次免审', async () => {
      const adapter = makeSequenceAdapter([
        [
          { type: 'tool_use_start', id: 'tu1', name: 'write_file' },
          { type: 'tool_use_end', id: 'tu1', input: { path: '/ws/1.txt', content: 'a' } },
          { type: 'tool_use_start', id: 'tu2', name: 'write_file' },
          { type: 'tool_use_end', id: 'tu2', input: { path: '/ws/2.txt', content: 'b' } },
          { type: 'done', stopReason: 'tool_use' },
        ],
        [
          { type: 'text_delta', text: '写入完成' },
          { type: 'done', stopReason: 'end_turn' },
        ],
      ]);
      mockedSelectAdapter.mockReturnValue(adapter);
      mockedExecute.mockResolvedValue({ ok: true, content: '{"bytes_written":1}' });

      const requestApproval = vi.fn().mockResolvedValueOnce('allow-session');
      const onSessionAllowTool = vi.fn();

      const events = await collect(
        runChatTurn({
          provider: 'anthropic',
          apiKey: 'sk-test',
          model: 'claude-sonnet-4-6',
          thinking: null,
          maxTokens: 4096,
          tools: BUILTIN_TOOLS,
          approvalMode: 'ask',
          requestApproval,
          onSessionAllowTool,
          history: () => [],
          nextAssistantId: () => 'asst',
          signal: new AbortController().signal,
        }),
      );

      expect(requestApproval).toHaveBeenCalledTimes(1);
      expect(onSessionAllowTool).toHaveBeenCalledWith('write_file');
      expect(mockedExecute).toHaveBeenCalledTimes(2);
      expect(events.filter((e) => e.type === 'tool_approval_required')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'tool_approval_resolved')).toHaveLength(1);
    });

    it('审批拒绝或 read-only 模式阻止写入执行并回传 isError=true', async () => {
      const adapter = makeSequenceAdapter([
        [
          { type: 'tool_use_start', id: 'tu_sh', name: 'run_shell' },
          { type: 'tool_use_end', id: 'tu_sh', input: { command: 'echo hi' } },
          { type: 'done', stopReason: 'tool_use' },
        ],
        [
          { type: 'text_delta', text: '好的，已取消执行。' },
          { type: 'done', stopReason: 'end_turn' },
        ],
      ]);
      mockedSelectAdapter.mockReturnValue(adapter);

      const events = await collect(
        runChatTurn({
          provider: 'anthropic',
          apiKey: 'sk-test',
          model: 'claude-sonnet-4-6',
          thinking: null,
          maxTokens: 4096,
          tools: BUILTIN_TOOLS,
          approvalMode: 'read-only',
          history: () => [],
          nextAssistantId: () => 'asst',
          signal: new AbortController().signal,
        }),
      );

      expect(mockedExecute).not.toHaveBeenCalled();
      const toolResult = events.find((e) => e.type === 'tool_result');
      expect(toolResult).toMatchObject({
        type: 'tool_result',
        toolUseId: 'tu_sh',
        isError: true,
      });
    });
  });

  describe('spawn_subagent nested execution', () => {
    it('原生调度 spawn_subagent 并产出 subagent_start / subagent_done / tool_result', async () => {
      const adapter = makeSequenceAdapter([
        // Main round 1: calls spawn_subagent
        [
          { type: 'tool_use_start', id: 'tu_sub', name: 'spawn_subagent' },
          {
            type: 'tool_use_end',
            id: 'tu_sub',
            input: { task: '总结代码安全风险', role: '安全专家' },
          },
          { type: 'done', stopReason: 'tool_use' },
        ],
        // Sub-agent round 1: returns summary
        [
          { type: 'text_delta', text: '发现 0 处高危注入，审批链路完备。' },
          { type: 'usage', usage: { input_tokens: 50, output_tokens: 20 } },
          { type: 'done', stopReason: 'end_turn' },
        ],
        // Main round 2: wraps up
        [
          { type: 'text_delta', text: '子代理审查完成，未发现高危风险。' },
          { type: 'done', stopReason: 'end_turn' },
        ],
      ]);
      mockedSelectAdapter.mockReturnValue(adapter);

      const events = await collect(
        runChatTurn({
          provider: 'anthropic',
          apiKey: 'sk-test',
          model: 'claude-sonnet-4-6',
          thinking: null,
          maxTokens: 4096,
          tools: BUILTIN_TOOLS,
          history: () => [],
          nextAssistantId: () => 'asst',
          signal: new AbortController().signal,
        }),
      );

      expect(events.some((e) => e.type === 'subagent_start' && e.role === '安全专家')).toBe(true);
      const doneEv = events.find((e) => e.type === 'subagent_done');
      expect(doneEv).toMatchObject({
        type: 'subagent_done',
        ok: true,
        turns: 1,
        summary: '发现 0 处高危注入，审批链路完备。',
      });
    });

    it('超过最大递归深度时拒绝再次 spawn_subagent', async () => {
      const adapter = makeSequenceAdapter([
        [
          { type: 'tool_use_start', id: 'tu_deep', name: 'spawn_subagent' },
          { type: 'tool_use_end', id: 'tu_deep', input: { task: 'nested' } },
          { type: 'done', stopReason: 'tool_use' },
        ],
        [{ type: 'done', stopReason: 'end_turn' }],
      ]);
      mockedSelectAdapter.mockReturnValue(adapter);

      const events = await collect(
        runChatTurn({
          provider: 'anthropic',
          apiKey: 'sk-test',
          model: 'claude-sonnet-4-6',
          thinking: null,
          maxTokens: 4096,
          tools: BUILTIN_TOOLS,
          subagentDepth: MAX_SUBAGENT_DEPTH,
          history: () => [],
          nextAssistantId: () => 'asst',
          signal: new AbortController().signal,
        }),
      );

      const tr = events.find((e) => e.type === 'tool_result');
      expect(tr).toMatchObject({ isError: true });
      if (tr?.type === 'tool_result') {
        expect(tr.content).toContain('递归深度');
      }
    });
  });

  describe('multimodal image blocks across all providers', () => {
    const imageMsg: ChatMessage = {
      id: 'u_img',
      role: 'user',
      content: [
        {
          type: 'image',
          mime_type: 'image/png',
          data_url: 'data:image/png;base64,iVBORw0KGgo=',
          name: 'ui.png',
        },
        { type: 'text', text: '分析这张界面截图' },
      ],
      createdAt: 1,
    };

    it('Anthropic / MiniMax / OpenAI / Custom adapters 均正确序列化 image block', () => {
      const adapterMsgs = chatMessageToAdapter(imageMsg);
      expect(Array.isArray(adapterMsgs[0]?.content)).toBe(true);

      const anth = toAnthropicMessages(adapterMsgs);
      expect(anth[0]?.content).toEqual([
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' },
        },
        { type: 'text', text: '分析这张界面截图' },
      ]);

      const oai = toOAIMessages(adapterMsgs);
      expect(oai[0]?.content).toEqual([
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        { type: 'text', text: '分析这张界面截图' },
      ]);

      const minimaxBody = buildMiniMaxRequestBody({
        model: 'MiniMax-M2.7',
        messages: adapterMsgs,
        max_tokens: 4096,
      });
      expect(minimaxBody.messages).toEqual(anth);

      const customProvider: CustomProvider = {
        id: 'custom:vision',
        name: 'Vision Proxy',
        protocol: 'openai-compatible',
        baseUrl: 'https://api.example.com/v1',
        modelIds: ['gpt-4o'],
        selectedModelId: 'gpt-4o',
        enabled: true,
        supportsThinking: false,
        supportsTools: true,
        streamMode: 'stream',
        createdAt: 0,
        updatedAt: 0,
      };
      const customBody = buildCustomProviderRequestBody(customProvider, {
        model: 'gpt-4o',
        messages: adapterMsgs,
        max_tokens: 4096,
      });
      expect(customBody.messages).toEqual(oai);
    });
  });

  describe('Claw 2.0 expanded toolbelt executor routing', () => {
    it('路由 edit_file / grep_search / run_shell / kb_search / create_artifact 并触发回调', async () => {
      const onCheckpoint = vi.fn();
      const onArtifact = vi.fn();
      const onShellStarted = vi.fn();
      const onShellFinished = vi.fn();

      mockedInvoke
        .mockResolvedValueOnce({
          path: '/ws/a.ts',
          checkpointId: 'cp_9',
          diff: '+updated',
          replacements: 1,
          bytesWritten: 20,
        })
        .mockResolvedValueOnce({
          rootPath: '/ws',
          matches: [{ path: '/ws/a.ts', lineNumber: 1, lineText: 'export const x = 1;' }],
          truncated: false,
        })
        .mockResolvedValueOnce({
          runId: 'sh_1',
          command: 'pnpm test:run',
          cwd: '/ws',
          exitCode: 0,
          stdout: 'passed',
          stderr: '',
          durationMs: 120,
          timedOut: false,
          cancelled: false,
        })
        .mockResolvedValueOnce([
          {
            chunkId: 'ch1',
            kbId: 'kb1',
            documentId: 'd1',
            documentTitle: 'spec.md',
            sourcePath: '/ws/spec.md',
            chunkIndex: 0,
            content: 'FTS5 RAG',
            score: 2.5,
          },
        ])
        .mockResolvedValueOnce({
          id: 'art_99',
          conversationId: 'c1',
          title: 'Arch',
          kind: 'mermaid',
          content: 'flowchart LR\nA-->B',
          version: 1,
          createdAt: 1,
        });

      const editRes = await executor.executeBuiltinTool(
        'edit_file',
        { path: '/ws/a.ts', target: 'old', replacement: 'new' },
        { workspaceRoot: '/ws', conversationId: 'c1', onCheckpointCreated: onCheckpoint },
      );
      expect(editRes.ok).toBe(true);
      expect(onCheckpoint).toHaveBeenCalledWith('cp_9', '/ws/a.ts', '+updated');

      const grepRes = await executor.executeBuiltinTool(
        'grep_search',
        { pattern: 'export' },
        { workspaceRoot: '/ws' },
      );
      expect(grepRes.ok).toBe(true);
      expect(JSON.parse(grepRes.content).matches).toHaveLength(1);

      const shellRes = await executor.executeBuiltinTool(
        'run_shell',
        { command: 'pnpm test:run' },
        { workspaceRoot: '/ws', onShellStarted, onShellFinished },
      );
      expect(shellRes.ok).toBe(true);
      expect(onShellStarted).toHaveBeenCalledTimes(1);
      expect(onShellFinished).toHaveBeenCalledTimes(1);

      const kbRes = await executor.executeBuiltinTool(
        'kb_search',
        { query: 'FTS5' },
        { kbIds: ['kb1'] },
      );
      expect(kbRes.ok).toBe(true);
      expect(JSON.parse(kbRes.content).hits).toHaveLength(1);

      const artRes = await executor.executeBuiltinTool(
        'create_artifact',
        { title: 'Arch', kind: 'mermaid', content: 'flowchart LR\nA-->B' },
        { conversationId: 'c1', onArtifactCreated: onArtifact },
      );
      expect(artRes.ok).toBe(true);
      expect(onArtifact).toHaveBeenCalledTimes(1);
    });
  });
});
