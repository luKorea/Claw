import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { resetBrowserDemoState } from '@/lib/browser-fallback';
import { getMcpCatalog, listMcpResources } from '@/lib/mcp';
import { setBrowserFallbackOverrideForTest } from '@/lib/tauri-bridge';
import {
  discoverLocalModels,
  editFilePatch,
  getUsageAnalytics,
  listAgentProfiles,
  listAutomations,
  listFileCheckpoints,
  listKnowledgeBases,
  listLocalSkills,
  listMemories,
  listWorkspaces,
  onShellOutput,
  revertFileCheckpoint,
  runShellCommand,
  searchKnowledgeBase,
  webFetch,
  webSearch,
} from '@/lib/workstation';
import type { ShellOutputEvent } from '@/types/workstation';

const mockedInvoke = vi.mocked(invoke);

describe('lib/workstation & dual bridge', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    setBrowserFallbackOverrideForTest(null);
  });

  afterEach(() => {
    setBrowserFallbackOverrideForTest(null);
  });

  describe('Tauri IPC contract routing (Vitest default)', () => {
    it('透传精确的 Rust 命令名与 camelCase 参数', async () => {
      mockedInvoke.mockResolvedValueOnce({
        path: '/ws/a.ts',
        checkpointId: 'cp_1',
        diff: '+new',
        replacements: 1,
        bytesWritten: 10,
      });

      const res = await editFilePatch({
        path: '/ws/a.ts',
        target: 'old',
        replacement: 'new',
        conversationId: 'c1',
      });
      expect(res.checkpointId).toBe('cp_1');
      expect(mockedInvoke).toHaveBeenCalledWith('edit_file_patch', {
        input: {
          path: '/ws/a.ts',
          target: 'old',
          replacement: 'new',
          conversationId: 'c1',
        },
      });
    });

    it('路由 web / local models / MCP 2025 命令', async () => {
      mockedInvoke
        .mockResolvedValueOnce({ url: 'https://a.dev', finalUrl: 'https://a.dev', status: 200, title: 'A', contentMarkdown: '# A', truncated: false })
        .mockResolvedValueOnce([{ title: 'Hit', url: 'https://a.dev', snippet: 's' }])
        .mockResolvedValueOnce([{ runtime: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', available: true, models: ['qwen2.5'] }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await webFetch('https://a.dev', 5000);
      await webSearch('tauri 2', 3);
      await discoverLocalModels();
      await listMcpResources('mcp_1');
      await getMcpCatalog();

      expect(mockedInvoke).toHaveBeenNthCalledWith(1, 'web_fetch', { url: 'https://a.dev', maxChars: 5000 });
      expect(mockedInvoke).toHaveBeenNthCalledWith(2, 'web_search', { query: 'tauri 2', maxResults: 3 });
      expect(mockedInvoke).toHaveBeenNthCalledWith(3, 'discover_local_models');
      expect(mockedInvoke).toHaveBeenNthCalledWith(4, 'list_mcp_resources', { serverId: 'mcp_1' });
      expect(mockedInvoke).toHaveBeenNthCalledWith(5, 'get_mcp_catalog');
    });
  });

  describe('Browser fallback demo layer', () => {
    beforeEach(() => {
      setBrowserFallbackOverrideForTest(true);
      resetBrowserDemoState();
    });

    it('提供预置完整 Claw 2.0 演示数据（2 工作区、4 Agent、6 Skills、1 KB、4 记忆、2 自动化、7 天用量）', async () => {
      const [workspaces, agents, skills, kbs, memories, automations, analytics, catalog] =
        await Promise.all([
          listWorkspaces(),
          listAgentProfiles(),
          listLocalSkills(),
          listKnowledgeBases(),
          listMemories(),
          listAutomations(),
          getUsageAnalytics(7),
          getMcpCatalog(),
        ]);

      expect(workspaces).toHaveLength(2);
      expect(agents).toHaveLength(4);
      expect(skills).toHaveLength(6);
      expect(kbs).toHaveLength(1);
      expect(memories).toHaveLength(4);
      expect(automations).toHaveLength(2);
      expect(analytics.byDay).toHaveLength(7);
      expect(analytics.byModel.length).toBeGreaterThanOrEqual(3);
      expect(catalog.length).toBeGreaterThanOrEqual(5);

      const hits = await searchKnowledgeBase([kbs[0]!.id], '审批门禁');
      expect(hits.length).toBeGreaterThan(0);
    });

    it('支持浏览器侧 edit_file_patch → checkpoint → revert 全闭环及 shell-output 事件广播', async () => {
      const patch = await editFilePatch({
        path: '/Users/demo/projects/claw-client/README.md',
        target: 'Claw 2.0 Local Agent Workstation',
        replacement: 'Claw 2.0 Autonomous Workstation',
        conversationId: 'conv_demo_architecture',
      });
      expect(patch.replacements).toBe(1);

      const checkpoints = await listFileCheckpoints('conv_demo_architecture');
      expect(checkpoints.some((c) => c.id === patch.checkpointId)).toBe(true);

      const reverted = await revertFileCheckpoint(patch.checkpointId);
      expect(reverted.restored).toBe(true);

      const chunks: ShellOutputEvent[] = [];
      const unlisten = await onShellOutput((ev) => chunks.push(ev));
      const shellRes = await runShellCommand({
        runId: 'sh_test_1',
        command: 'pnpm test:run',
      });
      unlisten();

      expect(shellRes.exitCode).toBe(0);
      expect(chunks.some((c) => c.runId === 'sh_test_1' && c.stream === 'stdout')).toBe(true);
    });
  });
});
