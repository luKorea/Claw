import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invoke } from '@tauri-apps/api/core';

import {
  executeTool,
  executeBuiltinTool,
  isMcpRuntimeToolName,
  makeMcpRuntimeToolName,
  mergeToolDefinitions,
  mcpToolToDefinition,
  resolveWorkspacePath,
} from '@/lib/tools/executor';

const mockedInvoke = vi.mocked(invoke);

describe('lib/tools/executor', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
  });

  describe('read_file', () => {
    it('正确把 max_bytes → maxBytes 映射', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/a', content: 'hi', size: 2 });
      const r = await executeBuiltinTool('read_file', { path: '/a', max_bytes: 1024 });
      expect(r.ok).toBe(true);
      // 关键回归保护:js 字段名 max_bytes,invoke 用 Rust serde rename 的 maxBytes
      expect(mockedInvoke).toHaveBeenCalledWith('read_text_file', {
        path: '/a',
        maxBytes: 1024,
      });
    });

    it('不带 max_bytes 也能调用', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/a', content: 'hi', size: 2 });
      const r = await executeBuiltinTool('read_file', { path: '/a' });
      expect(r.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenCalledWith('read_text_file', {
        path: '/a',
        maxBytes: undefined,
      });
    });

    it('返回的 content 是 JSON 字符串(含 size + content)', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/a', content: 'hi', size: 2 });
      const r = await executeBuiltinTool('read_file', { path: '/a' });
      const parsed = JSON.parse(r.content);
      expect(parsed.path).toBe('/a');
      expect(parsed.size).toBe(2);
      expect(parsed.content).toBe('hi');
    });
  });

  describe('list_dir', () => {
    it('调用 list_dir 并 JSON.stringify', async () => {
      mockedInvoke.mockResolvedValueOnce({
        path: '/a',
        entries: [{ name: 'x', path: '/a/x', is_dir: false, size: 1 }],
      });
      const r = await executeBuiltinTool('list_dir', { path: '/a' });
      expect(r.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenCalledWith('list_dir', { path: '/a' });
      expect(JSON.parse(r.content).entries[0].name).toBe('x');
    });
  });

  describe('write_file', () => {
    it('调用 write_text_file', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/a', bytes_written: 5 });
      const r = await executeBuiltinTool('write_file', { path: '/a', content: 'hello' });
      expect(r.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenCalledWith('write_text_file', {
        path: '/a',
        content: 'hello',
      });
      const parsed = JSON.parse(r.content);
      expect(parsed.path).toBe('/a');
      expect(parsed.bytes_written).toBe(5);
    });
  });

  describe('错误处理', () => {
    it('未知工具 → ok=false', async () => {
      const r = await executeBuiltinTool('unknown', {});
      expect(r.ok).toBe(false);
      expect(r.content).toMatch(/未知工具/);
    });

    it('invoke 抛错 → ok=false,content 含错误信息', async () => {
      mockedInvoke.mockRejectedValueOnce(new Error('path not allowed'));
      const r = await executeBuiltinTool('read_file', { path: '/etc/shadow' });
      expect(r.ok).toBe(false);
      expect(r.content).toContain('path not allowed');
    });

    it('invoke 抛非 Error → 字符串化', async () => {
      mockedInvoke.mockRejectedValueOnce('plain string error');
      const r = await executeBuiltinTool('read_file', { path: '/a' });
      expect(r.ok).toBe(false);
      expect(r.content).toContain('plain string error');
    });

    it('content 字段是 object 时被 JSON.stringify', async () => {
      // 模拟 list_dir 返回含复杂 entries
      mockedInvoke.mockResolvedValueOnce({
        path: '/d',
        entries: [
          { name: 'file1.txt', path: '/d/file1.txt', is_dir: false, size: 100 },
          { name: 'sub', path: '/d/sub', is_dir: true, size: 0 },
        ],
      });
      const r = await executeBuiltinTool('list_dir', { path: '/d' });
      const parsed = JSON.parse(r.content);
      expect(parsed.entries).toHaveLength(2);
      expect(parsed.entries[1].is_dir).toBe(true);
    });
  });

  describe('MCP 工具身份映射', () => {
    it('生成稳定且 provider-safe 的 runtime name', () => {
      expect(makeMcpRuntimeToolName('mcp_abc', 'read file')).toBe(
        'mcp__mcp_abc__read_file',
      );
      expect(isMcpRuntimeToolName('mcp__mcp_abc__read_file')).toBe(true);
      expect(isMcpRuntimeToolName('read_file')).toBe(false);
    });

    it('把 MCP tool 映射为 ToolDefinition 并保留归属信息', () => {
      const definition = mcpToolToDefinition({
        serverId: 'mcp_abc',
        serverName: 'Filesystem',
        originalName: 'read_file',
        runtimeName: 'mcp__mcp_abc__read_file',
        description: 'Read a file',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
        enabled: true,
        discoveredAt: 1,
      });

      expect(definition).toMatchObject({
        name: 'mcp__mcp_abc__read_file',
        description: '[MCP: Filesystem] Read a file',
        source: 'mcp',
        mcp_server_id: 'mcp_abc',
        mcp_original_name: 'read_file',
        mcp_server_name: 'Filesystem',
      });
      expect(definition.parameters.required).toEqual(['path']);
    });

    it('MCP schema 非 object 时降级为空对象参数', () => {
      const definition = mcpToolToDefinition({
        serverId: 'mcp_abc',
        serverName: 'Filesystem',
        originalName: 'ping',
        runtimeName: 'mcp__mcp_abc__ping',
        description: '',
        inputSchema: { type: 'string' },
        enabled: true,
        discoveredAt: 1,
      });

      expect(definition.parameters).toEqual({
        type: 'object',
        properties: {},
        required: [],
      });
    });

    it('合并内置工具和启用的 MCP tools,并跳过重复 runtime name', () => {
      const tools = mergeToolDefinitions(
        [
          {
            name: 'read_file',
            description: 'Read file',
            source: 'builtin',
            parameters: { type: 'object' },
          },
        ],
        [
          {
            serverId: 'mcp_abc',
            serverName: 'Filesystem',
            originalName: 'read_file',
            runtimeName: 'mcp__mcp_abc__read_file',
            description: 'Read through MCP',
            inputSchema: { type: 'object' },
            enabled: true,
            discoveredAt: 1,
          },
          {
            serverId: 'mcp_abc',
            serverName: 'Filesystem',
            originalName: 'disabled',
            runtimeName: 'mcp__mcp_abc__disabled',
            description: 'Disabled tool',
            inputSchema: { type: 'object' },
            enabled: false,
            discoveredAt: 1,
          },
          {
            serverId: 'mcp_abc',
            serverName: 'Filesystem',
            originalName: 'duplicate',
            runtimeName: 'read_file',
            description: 'Collision',
            inputSchema: { type: 'object' },
            enabled: true,
            discoveredAt: 1,
          },
        ],
      );

      expect(tools.map((tool) => tool.name)).toEqual([
        'read_file',
        'mcp__mcp_abc__read_file',
      ]);
      expect(tools[1]).toMatchObject({
        source: 'mcp',
        mcp_server_id: 'mcp_abc',
      });
    });

    it('executeTool 路由 MCP runtime name 到 call_mcp_tool', async () => {
      mockedInvoke.mockResolvedValueOnce({
        toolUseId: 'toolu_1',
        content: 'pong',
        isError: false,
        summary: 'Returned text content',
      });

      const result = await executeTool(
        'mcp__mcp_abc__ping',
        { message: 'hi' },
        { toolUseId: 'toolu_1' },
      );

      expect(result).toEqual({ ok: true, content: 'pong' });
      expect(mockedInvoke).toHaveBeenCalledWith('call_mcp_tool', {
        input: {
          runtimeName: 'mcp__mcp_abc__ping',
          arguments: { message: 'hi' },
          toolUseId: 'toolu_1',
        },
      });
    });

    it('executeTool 将 MCP isError 结果转换为 ok=false', async () => {
      mockedInvoke.mockResolvedValueOnce({
        toolUseId: 'toolu_1',
        content: 'MCP tool failed: server disabled',
        isError: true,
        summary: 'Server disabled',
        errorCategory: 'server_disabled',
      });

      const result = await executeTool(
        'mcp__mcp_abc__ping',
        { message: 'hi' },
        { toolUseId: 'toolu_1' },
      );

      expect(result).toEqual({
        ok: false,
        content: 'MCP tool failed: server disabled',
      });
    });

    it('executeTool 保留内置工具执行路径', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/a', content: 'hi', size: 2 });

      const result = await executeTool('read_file', { path: '/a' });

      expect(result.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenCalledWith('read_text_file', {
        path: '/a',
        maxBytes: undefined,
      });
    });
  });

  describe('工作区相对路径解析 (resolveWorkspacePath)', () => {
    it('按 workspaceRoot 解析相对路径，并保持绝对路径/home/Windows 盘符不变', () => {
      expect(resolveWorkspacePath('.', '/Users/dev/project/', true)).toBe(
        '/Users/dev/project',
      );
      expect(resolveWorkspacePath('./', '/Users/dev/project', true)).toBe(
        '/Users/dev/project',
      );
      expect(resolveWorkspacePath('', '/Users/dev/project/', true)).toBe(
        '/Users/dev/project',
      );
      expect(resolveWorkspacePath(undefined, '/Users/dev/project', true)).toBe(
        '/Users/dev/project',
      );
      expect(resolveWorkspacePath('', '/Users/dev/project', false)).toBe('');
      expect(resolveWorkspacePath('./src/App.tsx', '/Users/dev/project/')).toBe(
        '/Users/dev/project/src/App.tsx',
      );
      expect(resolveWorkspacePath('package.json', '/Users/dev/project///')).toBe(
        '/Users/dev/project/package.json',
      );
      expect(resolveWorkspacePath('/etc/hosts', '/Users/dev/project')).toBe('/etc/hosts');
      expect(resolveWorkspacePath('~/notes.md', '/Users/dev/project')).toBe('~/notes.md');
      expect(resolveWorkspacePath('$HOME/notes.md', '/Users/dev/project')).toBe(
        '$HOME/notes.md',
      );
      expect(resolveWorkspacePath('C:\\Users\\a.txt', '/Users/dev/project')).toBe(
        'C:\\Users\\a.txt',
      );
      expect(resolveWorkspacePath('D:/work/a.txt', '/Users/dev/project')).toBe(
        'D:/work/a.txt',
      );
      expect(resolveWorkspacePath('src/App.tsx', undefined)).toBe('src/App.tsx');
    });

    it('list_dir / read_file / write_file / edit_file 在传入 workspaceRoot 时自动解析相对路径', async () => {
      mockedInvoke.mockResolvedValueOnce({ path: '/Users/dev/proj', entries: [] });
      await executeBuiltinTool(
        'list_dir',
        { path: '.' },
        { workspaceRoot: '/Users/dev/proj/' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('list_dir', {
        path: '/Users/dev/proj',
      });

      mockedInvoke.mockResolvedValueOnce({ path: '/Users/dev/proj', entries: [] });
      await executeBuiltinTool(
        'list_dir',
        {},
        { workspaceRoot: '/Users/dev/proj' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('list_dir', {
        path: '/Users/dev/proj',
      });

      mockedInvoke.mockResolvedValueOnce({
        path: '/Users/dev/proj/package.json',
        content: '{}',
        size: 2,
      });
      await executeBuiltinTool(
        'read_file',
        { path: './package.json' },
        { workspaceRoot: '/Users/dev/proj' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('read_text_file', {
        path: '/Users/dev/proj/package.json',
        maxBytes: undefined,
      });

      mockedInvoke.mockResolvedValueOnce({
        path: '/Users/dev/proj/src/new.ts',
        bytes_written: 10,
        checkpoint_id: 'cp_write_1',
        diff: '+export {};',
      });
      const onCheckpointCreated = vi.fn();
      await executeBuiltinTool(
        'write_file',
        { path: 'src/new.ts', content: 'export {};' },
        {
          workspaceRoot: '/Users/dev/proj/',
          conversationId: 'conv_1',
          messageId: 'msg_1',
          onCheckpointCreated,
        },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('write_text_file', {
        path: '/Users/dev/proj/src/new.ts',
        content: 'export {};',
        workspaceRoot: '/Users/dev/proj/',
        conversationId: 'conv_1',
        messageId: 'msg_1',
      });
      expect(onCheckpointCreated).toHaveBeenCalledWith(
        'cp_write_1',
        '/Users/dev/proj/src/new.ts',
        '+export {};',
      );

      mockedInvoke.mockResolvedValueOnce({
        path: '/Users/dev/proj/src/App.tsx',
        checkpointId: 'cp_1',
        diff: '',
        replacements: 1,
      });
      await executeBuiltinTool(
        'edit_file',
        { path: 'src/App.tsx', target: 'a', replacement: 'b' },
        { workspaceRoot: '/Users/dev/proj/' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('edit_file_patch', {
        input: expect.objectContaining({
          path: '/Users/dev/proj/src/App.tsx',
          workspaceRoot: '/Users/dev/proj/',
        }),
      });

      mockedInvoke.mockResolvedValueOnce({ rootPath: '/Users/dev/proj/src', matches: [], truncated: false });
      await executeBuiltinTool(
        'grep_search',
        { pattern: 'hello', root_path: 'src' },
        { workspaceRoot: '/Users/dev/proj/' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('grep_search', {
        input: expect.objectContaining({
          pattern: 'hello',
          rootPath: '/Users/dev/proj/src',
        }),
      });

      mockedInvoke.mockResolvedValueOnce({ rootPath: '/Users/dev/proj', files: [], truncated: false });
      await executeBuiltinTool(
        'find_files',
        { pattern: '*.ts', root_path: '.' },
        { workspaceRoot: '/Users/dev/proj/' },
      );
      expect(mockedInvoke).toHaveBeenLastCalledWith('find_files', {
        input: expect.objectContaining({
          pattern: '*.ts',
          rootPath: '/Users/dev/proj',
        }),
      });
    });
  });

  describe('CDP Browser 工具路由', () => {
    it('executeTool 将 browser_navigate / browser_click / browser_close 路由到 CDP 命令并拦截危险 URL', async () => {
      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        url: 'https://example.com/',
        title: 'Example',
        headless: true,
        browserName: 'Chrome',
      });
      const navRes = await executeTool('browser_navigate', {
        url: 'https://example.com',
      });
      expect(navRes.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_navigate', {
        input: expect.objectContaining({ url: 'https://example.com/' }),
      });

      const ssrfBlocked = await executeTool('browser_navigate', {
        url: 'file:///etc/passwd',
      });
      expect(ssrfBlocked.ok).toBe(false);
      expect(ssrfBlocked.content).toContain('危险协议');

      mockedInvoke.mockResolvedValueOnce({
        sessionId: 'cdp_1',
        ok: true,
        url: 'https://example.com/',
        title: 'Example',
        message: 'clicked',
      });
      const clickRes = await executeTool('browser_click', {
        ref_or_selector: 'e1',
      });
      expect(clickRes.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenLastCalledWith('browser_click', {
        input: { target: 'e1' },
      });

      mockedInvoke.mockResolvedValueOnce(true);
      const closeRes = await executeTool('browser_close', {});
      expect(closeRes.ok).toBe(true);
    });
  });

  describe('OS Computer Use 桌面工具路由与安全拦截', () => {
    it('路由 desktop_list_windows 与 desktop_click，并拦截急停及密码管理器', async () => {
      mockedInvoke.mockResolvedValueOnce([
        {
          windowId: 'w1',
          appId: 'com.microsoft.VSCode',
          appName: 'Visual Studio Code',
          title: 'claw-client',
          pid: 100,
          x: 0,
          y: 0,
          width: 1200,
          height: 800,
          focused: true,
          isSecurityBlocked: false,
        },
      ]);
      const winRes = await executeTool('desktop_list_windows', {});
      expect(winRes.ok).toBe(true);
      expect(JSON.parse(winRes.content).windows).toHaveLength(1);

      // Kill-switch active blocks desktop_click immediately
      mockedInvoke.mockResolvedValueOnce({ active: true, reason: 'User pressed Esc' });
      const stoppedRes = await executeTool('desktop_click', { x: 100, y: 200 });
      expect(stoppedRes.ok).toBe(false);
      expect(stoppedRes.content).toContain('急停拦截');

      // Security app blocklist rejects 1Password even if kill-switch is inactive
      mockedInvoke.mockResolvedValueOnce({ active: false });
      const blockedAppRes = await executeTool('desktop_type', {
        text: 'secret',
        app_name: '1Password',
      });
      expect(blockedAppRes.ok).toBe(false);
      expect(blockedAppRes.content).toContain('安全红线拦截');

      // Allowed desktop_hotkey reaches desktop_perform_action with `request` payload
      mockedInvoke
        .mockResolvedValueOnce({ active: false })
        .mockResolvedValueOnce([
          { appId: 'com.microsoft.VSCode', appName: 'Visual Studio Code', policy: 'allow', updatedAt: 1 },
        ])
        .mockResolvedValueOnce({
          ok: true,
          blocked: false,
          action: 'hotkey',
          appName: 'Visual Studio Code',
          message: 'sent Command+S',
          executedAt: 10,
        });
      const hotkeyRes = await executeTool('desktop_hotkey', {
        keys: ['Command', 'S'],
        app_name: 'Visual Studio Code',
      });
      expect(hotkeyRes.ok).toBe(true);
      expect(mockedInvoke).toHaveBeenLastCalledWith('desktop_perform_action', {
        request: expect.objectContaining({
          action: 'hotkey',
          keys: ['Command', 'S'],
          appName: 'Visual Studio Code',
        }),
      });
    });
  });
});
