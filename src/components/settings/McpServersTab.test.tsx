import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { McpServersTab } from '@/components/settings/McpServersTab';
import { resetMcpServersStoreForTest } from '@/stores/mcpServers';
import type { McpServer, McpServerInput, McpServerStatus } from '@/types/mcp';

const mockedInvoke = vi.mocked(invoke);

const baseStatus: McpServerStatus = {
  serverId: 'mcp_created',
  phase: 'not_tested',
  supportsTools: false,
  toolCount: 0,
};

function makeServer(overrides: Partial<McpServer> = {}): McpServer {
  return {
    id: 'mcp_created',
    name: 'Filesystem',
    transport: 'local-command',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem'],
    workingDirectory: undefined,
    envKeys: ['API_TOKEN'],
    enabled: true,
    status: baseStatus,
    tools: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeServerFromInput(input: McpServerInput, id = `mcp_${input.name}`): McpServer {
  return makeServer({
    id,
    name: input.name,
    command: input.command,
    args: input.args,
    workingDirectory: input.workingDirectory,
    envKeys: Object.keys(input.env),
    enabled: input.enabled,
  });
}

async function handleDefaultInvoke(command: string, args?: unknown) {
  if (command === 'list_mcp_servers') {
    return [];
  }
  if (command === 'create_mcp_server') {
    const input = (args as { input: McpServerInput }).input;
    return makeServerFromInput(input);
  }
  if (command === 'update_mcp_server') {
    const input = (args as { input: McpServerInput & { id: string } }).input;
    return makeServerFromInput(input, input.id);
  }
  if (command === 'test_mcp_server') {
    return {
      serverId: 'mcp_created',
      phase: 'ready',
      supportsTools: true,
      toolCount: 1,
      lastCheckedAt: 2,
    };
  }
  if (command === 'set_mcp_server_enabled') {
    const input = args as { id: string; enabled: boolean };
    return makeServer({ id: input.id, enabled: input.enabled, updatedAt: 3 });
  }
  if (command === 'refresh_mcp_server_tools') {
    return {
      serverId: 'mcp_created',
      phase: 'ready',
      supportsTools: true,
      toolCount: 1,
      lastCheckedAt: 3,
    };
  }
  if (command === 'delete_mcp_server') {
    return undefined;
  }
  return undefined;
}

describe('McpServersTab', () => {
  beforeEach(() => {
    resetMcpServersStoreForTest();
    mockedInvoke.mockReset();
    mockedInvoke.mockImplementation(handleDefaultInvoke);
  });

  it('展示 MCP Server 列表和新建 MCP 服务行（且列表项支持键盘无障碍聚焦）', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    expect(await screen.findByText('已安装 MCP 服务')).toBeInTheDocument();
    const sidebar = screen.getByTestId('mcp-master-detail').querySelector('aside')!;
    const serverBtn = await within(sidebar).findByRole('button', { name: /Filesystem/ });
    expect(serverBtn).toBeInTheDocument();
    expect(screen.getByText('未测试')).toBeInTheDocument();
    expect(screen.getByText('新建 MCP 服务')).toBeInTheDocument();
    expect(screen.getByText('通过 JSON 或表单添加自定义服务')).toBeInTheDocument();
  });

  it('点击新建 MCP 服务默认打开可视化表单，切换至 JSON 配置可查看已有 MCP，关闭重开后重置回可视化表单', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByText('新建 MCP 服务'));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('新建 MCP 服务')).toBeInTheDocument();
    // 默认打开可视化表单
    expect(within(dialog).getByLabelText('Server 名称')).toBeInTheDocument();

    // 切换至 JSON 配置可查看已有 MCP
    fireEvent.click(within(dialog).getByRole('button', { name: 'JSON 配置' }));
    const textarea = within(dialog).getByLabelText('MCP JSON') as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value)).toEqual({
      mcpServers: {
        Filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem'],
          env: { API_TOKEN: '' },
        },
      },
    });

    // 关闭后重新打开「新建 MCP 服务」，Tab 应重置回「可视化表单」
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByText('新建 MCP 服务'));
    const reopened = screen.getByRole('dialog');
    expect(within(reopened).getByLabelText('Server 名称')).toBeInTheDocument();
    expect(within(reopened).queryByLabelText('MCP JSON')).not.toBeInTheDocument();
  });

  it('保存新增 JSON 时只创建新 server，不删除已有 server', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByText('新建 MCP 服务'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'JSON 配置' }));
    const textarea = within(dialog).getByLabelText('MCP JSON');
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          mcpServers: {
            GitHub: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: { GITHUB_TOKEN: 'secret' },
            },
          },
        }),
      },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存 JSON' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_mcp_server', {
        input: {
          name: 'GitHub',
          transport: 'local-command',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          workingDirectory: undefined,
          env: { GITHUB_TOKEN: 'secret' },
          enabled: true,
        },
      });
    });
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'delete_mcp_server',
      expect.anything(),
    );
  });

  it('编辑已有 server 时通过 JSON 更新配置', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [
          makeServer(),
          makeServer({
            id: 'mcp_github',
            name: 'GitHub',
            command: 'node',
            args: ['github-mcp.js'],
            envKeys: ['GITHUB_TOKEN'],
          }),
        ];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByLabelText('编辑 Filesystem'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('编辑 MCP Server「Filesystem」')).toBeInTheDocument();
    const textarea = within(dialog).getByLabelText('MCP JSON') as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value).mcpServers.GitHub).toEqual({
      command: 'node',
      args: ['github-mcp.js'],
      env: { GITHUB_TOKEN: '' },
    });
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify({
          mcpServers: {
            Filesystem: {
              command: 'uvx',
              args: ['mcp-server-filesystem'],
              env: { API_TOKEN: '' },
              disabled: true,
            },
          },
        }),
      },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存 JSON' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('update_mcp_server', {
        input: {
          id: 'mcp_created',
          name: 'Filesystem',
          transport: 'local-command',
          command: 'uvx',
          args: ['mcp-server-filesystem'],
          workingDirectory: undefined,
          env: { API_TOKEN: '' },
          enabled: false,
        },
      });
    });
    expect(mockedInvoke).not.toHaveBeenCalledWith(
      'create_mcp_server',
      expect.anything(),
    );
  });

  it('失败 server 可展开错误输出', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [
          makeServer({
            status: {
              serverId: 'mcp_created',
              phase: 'failed',
              supportsTools: false,
              toolCount: 0,
              lastCheckedAt: 4,
              errorCategory: 'startup_failed',
              errorMessage: 'stderr: [secret] could not start',
            },
          }),
        ];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByRole('button', { name: /连接异常 · 展开错误输出/ }));

    expect(screen.getByText('stderr: [secret] could not start')).toBeInTheDocument();
  });

  it('列表中可以启用或禁用 MCP Server', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByLabelText('启用 Filesystem'));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('set_mcp_server_enabled', {
        id: 'mcp_created',
        enabled: false,
      });
    });
  });

  it('测试和刷新 MCP Server', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByLabelText('测试 Filesystem'));
    fireEvent.click(await screen.findByLabelText('刷新 Filesystem'));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('test_mcp_server', {
        id: 'mcp_created',
      });
      expect(mockedInvoke).toHaveBeenCalledWith('refresh_mcp_server_tools', {
        id: 'mcp_created',
      });
    });
  });

  it('确认后删除 MCP Server', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        const deleted = mockedInvoke.mock.calls.some(
          ([name]) => name === 'delete_mcp_server',
        );
        return deleted ? [] : [makeServer()];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByLabelText('删除 Filesystem'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('delete_mcp_server', {
        id: 'mcp_created',
      });
    });
  });

  it('非法 JSON 留在弹窗中并展示错误', async () => {
    render(<McpServersTab />);

    fireEvent.click(await screen.findByText('新建 MCP 服务'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'JSON 配置' }));
    fireEvent.change(within(dialog).getByLabelText('MCP JSON'), {
      target: { value: '{bad json' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存 JSON' }));

    expect(await within(dialog).findByText(/MCP JSON 解析失败/)).toBeInTheDocument();
  });

  it('支持通过可视化表单添加 streamable-http 远程 MCP Server', async () => {
    render(<McpServersTab />);

    fireEvent.click(await screen.findByRole('button', { name: '添加远程 MCP' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Server 名称'), {
      target: { value: 'Context7' },
    });
    fireEvent.change(within(dialog).getByLabelText('远程端点 URL'), {
      target: { value: 'https://mcp.context7.com/mcp' },
    });
    fireEvent.change(within(dialog).getByLabelText(/HTTP 请求头/), {
      target: { value: 'Authorization: Bearer token-123' },
    });
    fireEvent.change(within(dialog).getByLabelText('请求超时（秒）'), {
      target: { value: '45' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存配置' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_mcp_server', {
        input: {
          name: 'Context7',
          transport: 'streamable-http',
          command: '',
          args: [],
          workingDirectory: undefined,
          env: {},
          url: 'https://mcp.context7.com/mcp',
          headers: { Authorization: 'Bearer token-123' },
          timeoutSecs: 45,
          enabled: true,
        },
      });
    });
  });

  it('ready 状态的 MCP Server 展示 Resources 与 Prompts 计数并支持展开检查', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [
          makeServer({
            status: {
              serverId: 'mcp_created',
              phase: 'ready',
              supportsTools: true,
              toolCount: 1,
            },
          }),
        ];
      }
      if (command === 'list_mcp_resources') {
        return [
          {
            serverId: 'mcp_created',
            serverName: 'Filesystem',
            uri: 'file:///docs/spec.md',
            name: 'Spec Doc',
          },
        ];
      }
      if (command === 'list_mcp_prompts') {
        return [
          {
            serverId: 'mcp_created',
            serverName: 'Filesystem',
            name: 'summarize_repo',
            description: '总结仓库结构',
            arguments: [],
          },
        ];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    const inspectorToggle = await screen.findByRole('button', {
      name: /1 资源 · 1 提示词/,
    });
    fireEvent.click(inspectorToggle);

    expect(await screen.findByText('Spec Doc')).toBeInTheDocument();
    expect(screen.getByText('summarize_repo')).toBeInTheDocument();
  });

  it('编辑弹窗可视化表单与 JSON Tab 支持双向同步，且详情页修改显示未保存脏态与切换确认', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'list_mcp_servers') {
        return [
          makeServer(),
          makeServer({
            id: 'mcp_github',
            name: 'GitHub',
            command: 'node',
            args: ['github-mcp.js'],
          }),
        ];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    // 1. 打开远程添加表单，填写后切到 JSON Tab 自动同步
    fireEvent.click(await screen.findByRole('button', { name: '添加远程 MCP' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Server 名称'), {
      target: { value: 'SyncedDocs' },
    });
    fireEvent.change(within(dialog).getByLabelText('远程端点 URL'), {
      target: { value: 'https://docs.example.com/mcp' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'JSON 配置' }));
    const jsonArea = within(dialog).getByLabelText('MCP JSON') as HTMLTextAreaElement;
    expect(JSON.parse(jsonArea.value).mcpServers.SyncedDocs).toMatchObject({
      transport: 'streamable-http',
      url: 'https://docs.example.com/mcp',
    });

    // 修改 JSON 后切回表单，表单字段同步更新
    const parsedJson = JSON.parse(jsonArea.value);
    parsedJson.mcpServers.SyncedDocs.url = 'https://docs-v2.example.com/mcp';
    fireEvent.change(jsonArea, {
      target: { value: JSON.stringify(parsedJson, null, 2) },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: /可视化表单/ }),
    );
    expect(
      (within(dialog).getByLabelText('远程端点 URL') as HTMLInputElement).value,
    ).toBe('https://docs-v2.example.com/mcp');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));

    // 2. 详情页修改启动命令后出现未保存提示，切到另一台服务器时弹出确认弹窗
    const cmdInput = await screen.findByLabelText('启动命令');
    fireEvent.change(cmdInput, { target: { value: 'uvx' } });
    expect(screen.getByTestId('mcp-unsaved-banner')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /GitHub/ }));
    const confirmDialog = await screen.findByRole('dialog');
    expect(confirmDialog).toHaveTextContent('存在未保存的 MCP 配置修改');
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '放弃修改并切换' }));
    expect((screen.getByLabelText('启动命令') as HTMLInputElement).value).toBe('node');
  });

  it('可从精选模板库一键添加 MCP Server', async () => {
    mockedInvoke.mockImplementation(async (command, args) => {
      if (command === 'get_mcp_catalog') {
        return [
          {
            id: 'cat_context7',
            name: 'Context7 Docs',
            description: '查询最新开源文档',
            category: '开发文档',
            transport: 'streamable-http',
            url: 'https://mcp.context7.com/mcp',
            envHints: [],
          },
        ];
      }
      return handleDefaultInvoke(command, args);
    });

    render(<McpServersTab />);

    fireEvent.click(await screen.findByRole('button', { name: '从精选模板库一键添加' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('Context7 Docs')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '一键添加' }));

    await waitFor(() => {
      expect(mockedInvoke).toHaveBeenCalledWith('create_mcp_server', {
        input: expect.objectContaining({
          name: 'Context7 Docs',
          transport: 'streamable-http',
          url: 'https://mcp.context7.com/mcp',
        }),
      });
    });
  });
});
