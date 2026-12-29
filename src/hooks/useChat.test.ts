import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import type * as ChatEngineModule from '@/lib/chat-engine';

vi.mock('@/lib/mcp', () => ({
  listMcpTools: vi.fn(),
}));

vi.mock('@/lib/chat-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof ChatEngineModule>();
  return {
    ...actual,
    runChatTurn: vi.fn(),
  };
});

import {
  buildUserContentBlocks,
  handleEngineEvent,
  resolveChatTools,
  useChat,
} from '@/hooks/useChat';
import { runChatTurn } from '@/lib/chat-engine';
import { listMcpTools } from '@/lib/mcp';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import { useChatStore } from '@/stores/chat';
import { useConversationsStore } from '@/stores/conversations';
import {
  resetCustomProvidersStoreForTest,
  useCustomProvidersStore,
} from '@/stores/customProviders';
import { useSettingsStore } from '@/stores/settings';
import { useWorkspacesStore } from '@/stores/workspaces';
import type { McpTool } from '@/types/mcp';

const mockedListMcpTools = vi.mocked(listMcpTools);
const mockedInvoke = vi.mocked(invoke);
const mockedRunChatTurn = vi.mocked(runChatTurn);

describe('hooks/useChat handleEngineEvent', () => {
  beforeEach(() => {
    useChatStore.getState().clear();
    useConversationsStore.setState({ list: [], currentId: null, loading: false });
    useWorkspacesStore.setState({
      workspaces: [],
      activeWorkspaceId: null,
      activeContext: null,
      loading: false,
    });
    resetCustomProvidersStoreForTest();
    useSettingsStore.setState({
      disabledProviders: [],
      providerBaseUrlOverrides: {},
      providerCustomModels: {},
    });
    mockedListMcpTools.mockReset();
    mockedInvoke.mockReset();
    mockedRunChatTurn.mockReset();
  });

  it('error 事件移除空内容的 streaming assistant 占位消息（消除孤儿空消息）并写入带服务商前缀的错误', async () => {
    useChatStore.getState().appendMessage({
      id: 'user-1',
      parentId: null,
      role: 'user',
      content: [{ type: 'text', text: '你好' }],
      createdAt: 1,
    });
    useChatStore.getState().appendMessage({
      id: 'assistant-1',
      parentId: 'user-1',
      role: 'assistant',
      content: [],
      streaming: true,
      createdAt: 2,
    });

    await handleEngineEvent(
      { type: 'error', message: 'DeepSeek API 402: Insufficient Balance', recoverable: true },
      {
        provider: 'deepseek',
        requestModel: 'deepseek-chat',
        onToolResult: vi.fn(),
        onPersist: vi.fn(),
      },
    );

    expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['user-1']);
    expect(useChatStore.getState().allMessages.map((m) => m.id)).toEqual(['user-1']);
    expect(useChatStore.getState().error).toBe(
      '[DeepSeek · api.deepseek.com] (deepseek-chat) DeepSeek API 402: Insufficient Balance',
    );
  });

  it('error 事件对已有部分输出内容的 assistant 保留消息并结束 streaming', async () => {
    useChatStore.getState().appendMessage({
      id: 'assistant-partial',
      role: 'assistant',
      content: [{ type: 'text', text: '已输出的部分内容' }],
      streaming: true,
      createdAt: 1,
    });

    await handleEngineEvent(
      { type: 'error', message: '代理请求失败', recoverable: true },
      {
        onToolResult: vi.fn(),
        onPersist: vi.fn(),
      },
    );

    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0]?.streaming).toBe(false);
    expect(useChatStore.getState().error).toBe('代理请求失败');
  });

  it('custom provider 报错时在错误消息中标注自定义名称与主机名', async () => {
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });

    useChatStore.getState().appendMessage({
      id: 'assistant-custom',
      role: 'assistant',
      content: [],
      streaming: true,
      createdAt: 1,
    });

    await handleEngineEvent(
      { type: 'error', message: 'HTTP 401 invalid_api_key', recoverable: true },
      {
        provider: 'custom:quwork',
        requestModel: 'deepseek-v4-pro',
        onToolResult: vi.fn(),
        onPersist: vi.fn(),
      },
    );

    expect(useChatStore.getState().messages).toHaveLength(0);
    expect(useChatStore.getState().error).toBe(
      '[QuWork · llm.quwork.cn] (deepseek-v4-pro) HTTP 401 invalid_api_key',
    );
  });

  it('resolveChatTools 合并启用的 MCP tools 并保留内置禁用项', async () => {
    const mcpTool: McpTool = {
      serverId: 'mcp_abc',
      serverName: 'Filesystem',
      originalName: 'read_file',
      runtimeName: 'mcp__mcp_abc__read_file',
      description: 'Read through MCP',
      inputSchema: { type: 'object' },
      enabled: true,
      discoveredAt: 1,
    };
    mockedListMcpTools.mockResolvedValueOnce([mcpTool]);

    const tools = await resolveChatTools(['write_file']);

    expect(mockedListMcpTools).toHaveBeenCalledWith();
    const expectedBuiltins = BUILTIN_TOOLS.filter((t) => t.name !== 'write_file').map(
      (t) => t.name,
    );
    expect(tools.map((tool) => tool.name)).toEqual([
      ...expectedBuiltins,
      'mcp__mcp_abc__read_file',
    ]);
  });

  it('resolveChatTools 支持按 AgentProfile 收窄工具与 MCP server 列表', async () => {
    const mcpToolA: McpTool = {
      serverId: 'mcp_a',
      serverName: 'A',
      originalName: 'ping',
      runtimeName: 'mcp__mcp_a__ping',
      description: 'A',
      inputSchema: { type: 'object' },
      enabled: true,
      discoveredAt: 1,
    };
    const mcpToolB: McpTool = {
      serverId: 'mcp_b',
      serverName: 'B',
      originalName: 'pong',
      runtimeName: 'mcp__mcp_b__pong',
      description: 'B',
      inputSchema: { type: 'object' },
      enabled: true,
      discoveredAt: 1,
    };
    mockedListMcpTools.mockResolvedValueOnce([mcpToolA, mcpToolB]);

    const tools = await resolveChatTools([], {
      allowedBuiltins: ['read_file', 'grep_search'],
      allowedMcpServerIds: ['mcp_a'],
    });

    expect(tools.map((t) => t.name)).toEqual([
      'read_file',
      'grep_search',
      'mcp__mcp_a__ping',
    ]);
  });

  it('buildUserContentBlocks 正确装配多模态图片、文本附件与 @ 上下文', () => {
    const blocks = buildUserContentBlocks(
      '帮我检查这个页面',
      [
        {
          id: 'att1',
          kind: 'image',
          name: 'shot.png',
          mimeType: 'image/png',
          sizeBytes: 120,
          dataUrl: 'data:image/png;base64,AAAA',
        },
        {
          id: 'att2',
          kind: 'text',
          name: 'notes.txt',
          mimeType: 'text/plain',
          sizeBytes: 12,
          extractedText: 'line 1',
        },
      ],
      [
        {
          id: 'm1',
          type: 'file',
          label: 'App.tsx',
          value: 'src/App.tsx',
          content: 'export default function App() {}',
        },
      ],
    );

    expect(blocks[0]).toEqual({
      type: 'image',
      mime_type: 'image/png',
      data_url: 'data:image/png;base64,AAAA',
      name: 'shot.png',
    });
    expect(blocks[1]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('<context type="file" label="App.tsx"'),
    });
    if (blocks[1]?.type === 'text') {
      expect(blocks[1].text).toContain('<attachment name="notes.txt"');
      expect(blocks[1].text).toContain('帮我检查这个页面');
    }
  });

  it('handleEngineEvent 跟踪 subagent_start 与 subagent_done 状态', async () => {
    await handleEngineEvent(
      {
        type: 'subagent_start',
        toolUseId: 'tu_sub',
        subagentId: 'sub_1',
        task: '检查构建配置',
        role: '工程专家',
        model: 'claude-sonnet-4-6',
      },
      { onToolResult: vi.fn(), onPersist: vi.fn() },
    );

    expect(useChatStore.getState().activeSubagents).toHaveLength(1);
    expect(useChatStore.getState().activeSubagents[0]?.status).toBe('running');

    await handleEngineEvent(
      {
        type: 'subagent_done',
        toolUseId: 'tu_sub',
        subagentId: 'sub_1',
        ok: true,
        summary: '配置正常',
        turns: 2,
        usage: null,
      },
      { onToolResult: vi.fn(), onPersist: vi.fn() },
    );

    expect(useChatStore.getState().activeSubagents[0]).toMatchObject({
      status: 'done',
      summary: '配置正常',
      turns: 2,
    });
  });

  it('useChat().send 在禁用官方 DeepSeek 时将裸模型 ID 路由至自定义平台，且异常中断时清理空占位消息并附加服务商前缀', async () => {
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:quwork',
          name: 'QuWork',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });
    useSettingsStore.setState({
      disabledProviders: ['deepseek'],
    });
    mockedListMcpTools.mockResolvedValue([]);
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'list_configured_providers') return ['deepseek'];
      if (cmd === 'get_api_key') {
        const provider = (args as { provider?: string } | undefined)?.provider;
        if (provider !== 'custom:quwork') {
          throw new Error(`unexpected provider key lookup: ${String(provider)}`);
        }
        return 'sk-quwork';
      }
      if (cmd === 'create_conversation') {
        return {
          id: 'conv_1',
          title: '测试对话',
          model: 'custom-model:quwork:deepseek-v4-pro',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          created_at: 1,
          updated_at: 1,
        };
      }
      if (cmd === 'get_conversation') {
        return {
          id: 'conv_1',
          title: '测试对话',
          model: 'custom-model:quwork:deepseek-v4-pro',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          created_at: 1,
          updated_at: 1,
        };
      }
      if (cmd === 'save_message') return {};
      return undefined;
    });

    mockedRunChatTurn.mockImplementationOnce(async function* () {
      yield { type: 'turn_start', turn: 1, messageId: 'asst_empty_fail' };
      throw new Error('HTTP 502 Bad Gateway');
    });

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send({
        text: '测试发送',
        model: 'deepseek-v4-pro',
      });
    });

    expect(mockedRunChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'custom:quwork',
        model: 'deepseek-v4-pro',
        apiKey: 'sk-quwork',
      }),
    );
    // 失败的空 assistant 占位已被移除，仅保留用户消息
    expect(useChatStore.getState().messages.map((m) => m.role)).toEqual(['user']);
    expect(useChatStore.getState().error).toBe(
      '[QuWork · llm.quwork.cn] (deepseek-v4-pro) HTTP 502 Bad Gateway',
    );
  });

  it('欢迎页首条发送尊重用户在 HeaderModelPicker 选中的 settings.defaultModel，不被激活工作区 defaultModel 劫持或回写', async () => {
    useCustomProvidersStore.setState({
      providers: [
        {
          id: 'custom:llm',
          name: 'LLM',
          protocol: 'openai-compatible',
          baseUrl: 'https://llm.quwork.cn/v1',
          modelIds: ['deepseek-v4-pro'],
          selectedModelId: 'deepseek-v4-pro',
          enabled: true,
          supportsThinking: true,
          supportsTools: true,
          streamMode: 'auto',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      hydrated: true,
    });
    useWorkspacesStore.setState({
      workspaces: [
        {
          id: 'ws_1',
          name: 'Demo Workspace',
          rootPath: '/Users/dev/demo',
          defaultModel: 'claude-sonnet-4-6',
          approvalMode: 'ask',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceId: 'ws_1',
      activeContext: null,
      loading: false,
    });
    useSettingsStore.setState({
      defaultModel: 'custom-model:llm:deepseek-v4-pro',
      disabledProviders: [],
    });
    mockedListMcpTools.mockResolvedValue([]);

    let createdModel: string | null = null;
    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'list_configured_providers') return ['anthropic'];
      if (cmd === 'get_api_key') return 'sk-llm';
      if (cmd === 'create_conversation') {
        const input = (args as { input?: { model?: string } } | undefined)?.input;
        createdModel = input?.model ?? null;
        return {
          id: 'conv_ws_wysiwyg',
          title: '首条测试',
          model: createdModel ?? 'custom-model:llm:deepseek-v4-pro',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          workspace_id: 'ws_1',
          created_at: 1,
          updated_at: 1,
        };
      }
      if (cmd === 'get_conversation') {
        return {
          id: 'conv_ws_wysiwyg',
          title: '首条测试',
          model: createdModel ?? 'custom-model:llm:deepseek-v4-pro',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          workspace_id: 'ws_1',
          created_at: 1,
          updated_at: 1,
        };
      }
      if (cmd === 'save_message') return {};
      return undefined;
    });

    mockedRunChatTurn.mockImplementationOnce(async function* () {
      yield { type: 'turn_start', turn: 1, messageId: 'asst_ws_1' };
      yield { type: 'text_delta', messageId: 'asst_ws_1', text: 'OK' };
      yield { type: 'turn_done', turn: 1, messageId: 'asst_ws_1', usage: null };
      yield { type: 'final_done', totalTurns: 1, lastUsage: null };
    });

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send({ text: '第一条消息' });
    });

    expect(createdModel).toBe('custom-model:llm:deepseek-v4-pro');
    expect(mockedRunChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'custom:llm',
        model: 'deepseek-v4-pro',
      }),
    );
    expect(useSettingsStore.getState().defaultModel).toBe(
      'custom-model:llm:deepseek-v4-pro',
    );
  });

  it('tool_result 产生后通过原子 save_message 持久化 tool_results（绝不 delete_message），且不把中间气泡锁回 streaming=true', async () => {
    useSettingsStore.setState({
      defaultModel: 'claude-sonnet-4-6',
      disabledProviders: [],
    });
    mockedListMcpTools.mockResolvedValue([]);

    const savedPayloads: Array<Record<string, unknown>> = [];
    const deletedIds: string[] = [];

    mockedInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'list_configured_providers') return ['anthropic'];
      if (cmd === 'get_api_key') return 'sk-ant-test';
      if (cmd === 'create_conversation') {
        return {
          id: 'conv_tool_persist',
          title: '读取文件',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          created_at: 1,
          updated_at: 1,
        };
      }
      if (cmd === 'get_conversation') {
        return {
          id: 'conv_tool_persist',
          title: '读取文件',
          model: 'claude-sonnet-4-6',
          system_prompt: null,
          thinking_enabled: 0,
          thinking_budget: null,
          created_at: 1,
          updated_at: 2,
        };
      }
      if (cmd === 'save_message') {
        savedPayloads.push((args as { input: Record<string, unknown> }).input);
        return {};
      }
      if (cmd === 'delete_message') {
        deletedIds.push(String((args as { id?: string }).id ?? ''));
        return undefined;
      }
      return undefined;
    });

    mockedRunChatTurn.mockImplementationOnce(async function* () {
      yield { type: 'turn_start', turn: 1, messageId: 'asst_tool_1' };
      yield { type: 'thinking_delta', messageId: 'asst_tool_1', thinking: '先读取文件' };
      yield {
        type: 'tool_use_start',
        messageId: 'asst_tool_1',
        id: 'tu_read_1',
        name: 'read_file',
      };
      yield {
        type: 'tool_use_end',
        messageId: 'asst_tool_1',
        id: 'tu_read_1',
        input: { path: 'README.md' },
      };
      yield {
        type: 'turn_done',
        turn: 1,
        messageId: 'asst_tool_1',
        usage: { input_tokens: 120, output_tokens: 40 },
      };
      yield {
        type: 'tool_result',
        toolUseId: 'tu_read_1',
        content: '{"content":"hello"}',
        isError: false,
      };
      yield { type: 'turn_start', turn: 2, messageId: 'asst_tool_2' };
      yield { type: 'text_delta', messageId: 'asst_tool_2', text: '文件内容是 hello' };
      yield {
        type: 'turn_done',
        turn: 2,
        messageId: 'asst_tool_2',
        usage: { input_tokens: 180, output_tokens: 20 },
      };
      yield { type: 'final_done', totalTurns: 2, lastUsage: { input_tokens: 180, output_tokens: 20 } };
    });

    const { result } = renderHook(() => useChat());
    await act(async () => {
      await result.current.send({ text: '读一下 README.md' });
    });

    expect(deletedIds).toEqual([]);
    const asst1Saves = savedPayloads.filter((p) => p.id === 'asst_tool_1');
    const latestAsst1Save = asst1Saves[asst1Saves.length - 1];
    expect(latestAsst1Save).toBeDefined();
    expect(latestAsst1Save?.tool_results).toContain('tu_read_1');
    expect(latestAsst1Save?.content).toContain('"type":"tool_result"');
    expect(latestAsst1Save?.thinking).toBe('先读取文件');

    const storedAsst1 = useChatStore
      .getState()
      .messages.find((m) => m.id === 'asst_tool_1');
    expect(storedAsst1?.streaming).toBe(false);
  });
});
