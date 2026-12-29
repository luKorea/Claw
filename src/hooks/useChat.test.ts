import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mcp', () => ({
  listMcpTools: vi.fn(),
}));

import {
  buildUserContentBlocks,
  handleEngineEvent,
  resolveChatTools,
} from '@/hooks/useChat';
import { listMcpTools } from '@/lib/mcp';
import { BUILTIN_TOOLS } from '@/lib/tools/builtin';
import { useChatStore } from '@/stores/chat';
import type { McpTool } from '@/types/mcp';

const mockedListMcpTools = vi.mocked(listMcpTools);

describe('hooks/useChat handleEngineEvent', () => {
  beforeEach(() => {
    useChatStore.getState().clear();
    mockedListMcpTools.mockReset();
  });

  it('error 事件结束最近的 assistant streaming 并写入错误', async () => {
    useChatStore.getState().appendMessage({
      id: 'assistant-1',
      role: 'assistant',
      content: [],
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

    expect(useChatStore.getState().messages[0]?.streaming).toBe(false);
    expect(useChatStore.getState().error).toBe('代理请求失败');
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
});
