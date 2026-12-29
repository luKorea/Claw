import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';

import { AgentsSkillsView } from '@/components/studios/AgentsSkillsView';
import { AnalyticsView } from '@/components/studios/AnalyticsView';
import { AutomationsView } from '@/components/studios/AutomationsView';
import { KnowledgeView } from '@/components/studios/KnowledgeView';
import { MemoryView } from '@/components/studios/MemoryView';
import { resetAgentsStoreForTest, useAgentsStore } from '@/stores/agents';
import { resetAutomationsStoreForTest, useAutomationsStore } from '@/stores/automations';
import { useConversationsStore } from '@/stores/conversations';
import { resetKnowledgeStoreForTest, useKnowledgeStore } from '@/stores/knowledge';
import { resetMcpServersStoreForTest } from '@/stores/mcpServers';
import { resetMemoriesStoreForTest, useMemoriesStore } from '@/stores/memories';
import { resetSkillsStoreForTest, useSkillsStore } from '@/stores/skills';
import { resetWorkspacesStoreForTest, useWorkspacesStore } from '@/stores/workspaces';
import { resetWorkstationStoreForTest, useWorkstationStore } from '@/stores/workstation';
import type {
  AgentProfile,
  AutomationRun,
  AutomationTask,
  KbDocument,
  KbSearchHit,
  KnowledgeBase,
  MemoryEntry,
  SkillSummary,
  UsageAnalytics,
  Workspace,
} from '@/types/workstation';

const mockedInvoke = vi.mocked(invoke);

const executeAutomationTaskMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/automation-runner', () => ({
  executeAutomationTask: (...args: unknown[]) => executeAutomationTaskMock(...args),
}));

const DEMO_WORKSPACE: Workspace = {
  id: 'ws_1',
  name: 'claw-client',
  rootPath: '/Users/dev/claw-client',
  defaultModel: 'claude-sonnet-4-6',
  approvalMode: 'ask',
  createdAt: 1000,
  updatedAt: 2000,
};

const DEMO_AGENTS: AgentProfile[] = [
  {
    id: 'agent_arch',
    name: '系统架构师',
    avatar: '🧭',
    description: '擅长系统设计与代码审查',
    model: 'claude-sonnet-4-6',
    thinkingBudget: 8000,
    systemPrompt: '你是资深架构师',
    enabledTools: ['read_file', 'grep_search'],
    mcpServerIds: ['mcp_1'],
    skillNames: ['code-review'],
    kbIds: ['kb_1'],
    builtin: true,
    createdAt: 1000,
    updatedAt: 2000,
  },
  {
    id: 'agent_custom',
    name: '前端精修助手',
    avatar: '🎨',
    description: '专注 UI 细节与可访问性',
    model: 'MiniMax-M2.7',
    thinkingBudget: null,
    systemPrompt: '你是前端专家',
    enabledTools: ['read_file', 'create_artifact'],
    mcpServerIds: [],
    skillNames: [],
    kbIds: [],
    builtin: false,
    createdAt: 1000,
    updatedAt: 2000,
  },
];

const DEMO_SKILLS: SkillSummary[] = [
  {
    id: 'skill_1',
    name: 'code-review',
    description: '结构化代码审查清单',
    source: 'global',
    path: '/Users/dev/.agents/skills/code-review/SKILL.md',
    updatedAt: 2000,
  },
  {
    id: 'skill_2',
    name: 'sql-tuning',
    description: 'SQLite FTS5 查询调优',
    source: 'claude',
    path: '/Users/dev/.claude/skills/sql-tuning/SKILL.md',
    updatedAt: 2000,
  },
  {
    id: 'skill_3',
    name: 'react-rules',
    description: '项目 React 19 规范',
    source: 'workspace',
    path: '/Users/dev/claw-client/.claw/skills/react-rules/SKILL.md',
    updatedAt: 2000,
  },
];

const DEMO_KBS: KnowledgeBase[] = [
  {
    id: 'kb_1',
    name: 'Claw 工程手册',
    description: 'IPC 契约与架构文档',
    embeddingModel: 'local-hybrid-fts5',
    documentCount: 1,
    chunkCount: 2,
    createdAt: 1000,
    updatedAt: 2000,
  },
];

const DEMO_DOCS: KbDocument[] = [
  {
    id: 'doc_1',
    kbId: 'kb_1',
    title: 'architecture.md',
    sourcePath: '/Users/dev/claw-client/docs/architecture.md',
    mimeType: 'text/markdown',
    chunkCount: 2,
    sizeBytes: 4096,
    createdAt: 2000,
  },
];

const DEMO_HITS: KbSearchHit[] = [
  {
    chunkId: 'chunk_1',
    kbId: 'kb_1',
    documentId: 'doc_1',
    documentTitle: 'architecture.md',
    sourcePath: '/Users/dev/claw-client/docs/architecture.md',
    chunkIndex: 0,
    content: '审批门禁支持只读、询问、工作区自动和全自动四种策略。',
    score: 3.45,
  },
];

const DEMO_MEMORIES: MemoryEntry[] = [
  {
    id: 'mem_1',
    scope: 'global',
    workspaceId: null,
    category: 'preference',
    content: '默认使用中文回复并保持严格 TypeScript 类型',
    enabled: true,
    createdAt: 1000,
    updatedAt: 2000,
  },
  {
    id: 'mem_2',
    scope: 'workspace',
    workspaceId: 'ws_1',
    category: 'decision',
    content: '知识库采用本机 SQLite FTS5 混合检索架构',
    enabled: true,
    createdAt: 1000,
    updatedAt: 3000,
  },
];

const DEMO_TASKS: AutomationTask[] = [
  {
    id: 'auto_1',
    name: '每日仓库巡检',
    cronExpr: '0 9 * * 1-5',
    prompt: '检查 git status 与最近 24h 改动生成简报',
    workspaceId: 'ws_1',
    agentProfileId: 'agent_arch',
    model: 'claude-sonnet-4-6',
    enabled: true,
    lastRunAt: 2000,
    nextRunAt: 5000,
    lastStatus: 'success',
    createdAt: 1000,
    updatedAt: 2000,
  },
];

const DEMO_RUNS: AutomationRun[] = [
  {
    id: 'arun_1',
    automationId: 'auto_1',
    status: 'success',
    startedAt: 2000,
    finishedAt: 3200,
    summary: '仓库无未提交冲突，全部单测绿灯。',
    conversationId: 'conv_auto_1',
    errorMessage: null,
  },
];

const DEMO_ANALYTICS: UsageAnalytics = {
  totalInputTokens: 120_000,
  totalOutputTokens: 40_000,
  totalReasoningTokens: 5_000,
  totalCacheReadTokens: 30_000,
  totalRequests: 24,
  byDay: [
    { date: '2026-12-26', inputTokens: 50_000, outputTokens: 18_000, requests: 10 },
    { date: '2026-12-27', inputTokens: 70_000, outputTokens: 22_000, requests: 14 },
  ],
  byModel: [
    {
      model: 'claude-sonnet-4-6',
      inputTokens: 80_000,
      outputTokens: 30_000,
      cacheReadTokens: 20_000,
      requests: 16,
    },
    {
      model: 'MiniMax-M2.7',
      inputTokens: 40_000,
      outputTokens: 10_000,
      cacheReadTokens: 10_000,
      requests: 8,
    },
  ],
};

function resetAllStores() {
  resetWorkstationStoreForTest();
  resetWorkspacesStoreForTest();
  resetAgentsStoreForTest();
  resetSkillsStoreForTest();
  resetKnowledgeStoreForTest();
  resetMemoriesStoreForTest();
  resetAutomationsStoreForTest();
  resetMcpServersStoreForTest();
  useConversationsStore.setState({ list: [], currentId: null, loading: false });
}

describe('Claw 2.0 Studio Views', () => {
  beforeEach(() => {
    resetAllStores();
    mockedInvoke.mockReset();
    useWorkspacesStore.setState({
      workspaces: [DEMO_WORKSPACE],
      activeWorkspaceId: DEMO_WORKSPACE.id,
      hydrated: true,
    });
  });

  describe('AgentsSkillsView', () => {
    beforeEach(() => {
      useAgentsStore.setState({ profiles: DEMO_AGENTS, hydrated: true });
      useSkillsStore.setState({ skills: DEMO_SKILLS, hydrated: true });
      useKnowledgeStore.setState({ knowledgeBases: DEMO_KBS, hydrated: true });
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'list_mcp_servers') return [];
        if (cmd === 'list_configured_providers') return [];
        if (cmd === 'list_custom_providers') return [];
        if (cmd === 'create_conversation') {
          const input = (args as { input: Record<string, unknown> }).input;
          return {
            id: 'conv_agent_new',
            title: String(input.title),
            model: String(input.model),
            system_prompt: input.system_prompt ?? null,
            thinking_enabled: input.thinking_enabled ? 1 : 0,
            thinking_budget: input.thinking_budget ?? null,
            workspace_id: input.workspace_id ?? null,
            agent_profile_id: input.agent_profile_id ?? null,
            created_at: 100,
            updated_at: 100,
          };
        }
        if (cmd === 'upsert_agent_profile') {
          const input = (args as { input: Record<string, unknown> }).input;
          return {
            id: 'agent_created',
            ...input,
            builtin: false,
            createdAt: 500,
            updatedAt: 500,
          };
        }
        if (cmd === 'read_skill_content') {
          return '# Code Review\n检查类型安全与边界条件';
        }
        if (cmd === 'save_local_skill') {
          const a = args as { name: string; description: string };
          return {
            id: `skill_${a.name}`,
            name: a.name,
            description: a.description,
            source: 'workspace',
            path: `/Users/dev/claw-client/.claw/skills/${a.name}/SKILL.md`,
            updatedAt: 9999,
          };
        }
        return undefined;
      });
    });

    it('渲染 Agent 卡片并支持以指定 Agent 创建对话跳转到 chat', async () => {
      render(<AgentsSkillsView />);

      expect(screen.getByText('系统架构师')).toBeInTheDocument();
      expect(screen.getByText('前端精修助手')).toBeInTheDocument();

      const startButtons = screen.getAllByRole('button', { name: '以此 Agent 开始对话' });
      fireEvent.click(startButtons[0]!);

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('create_conversation', {
          input: expect.objectContaining({
            agent_profile_id: 'agent_arch',
            model: 'claude-sonnet-4-6',
            workspace_id: 'ws_1',
          }),
        });
      });
      expect(useWorkstationStore.getState().activeNavView).toBe('chat');
      expect(useAgentsStore.getState().activeProfileId).toBe('agent_arch');
    });

    it('通过弹窗新建自定义 Agent 角色', async () => {
      render(<AgentsSkillsView />);

      fireEvent.click(screen.getByRole('button', { name: '新建 Agent' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('角色名称'), {
        target: { value: 'Rust 内核审计员' },
      });
      fireEvent.change(within(dialog).getByLabelText('系统提示词 (System Prompt)'), {
        target: { value: '审计 Tauri IPC 边界与路径沙箱' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '创建 Agent' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('upsert_agent_profile', {
          input: expect.objectContaining({
            name: 'Rust 内核审计员',
            systemPrompt: '审计 Tauri IPC 边界与路径沙箱',
          }),
        });
      });
      expect(await screen.findByText('Rust 内核审计员')).toBeInTheDocument();
    });

    it('切换到 SKILL.md 技能库以 Markdown 渲染正文，支持新建（不手拼 YAML frontmatter）、编辑与二次确认删除，切 Tab 同步 activeNavView', async () => {
      const deletedPaths: string[] = [];
      const baseImpl = mockedInvoke.getMockImplementation();
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'delete_local_skill') {
          deletedPaths.push((args as { path: string }).path);
          return undefined;
        }
        return baseImpl ? baseImpl(cmd, args) : undefined;
      });

      useWorkstationStore.setState({ activeNavView: 'skills' });
      render(<AgentsSkillsView />);

      expect(await screen.findByRole('heading', { name: 'code-review' })).toBeInTheDocument();
      expect(screen.getByText('sql-tuning')).toBeInTheDocument();
      expect(screen.getByText('react-rules')).toBeInTheDocument();
      // Skill 详情由 Markdown 渲染为真正的 <h1> 标题而非纯文本 <pre>
      expect(await screen.findByRole('heading', { name: 'Code Review' })).toBeInTheDocument();
      expect(screen.getByText(/检查类型安全与边界条件/)).toBeInTheDocument();

      // 1. 新建 Skill：只传纯正文，不手拼 YAML frontmatter
      fireEvent.click(screen.getByRole('button', { name: '新建 Skill' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Skill 名称 (kebab-case)'), {
        target: { value: 'api-contract' },
      });
      fireEvent.change(within(dialog).getByLabelText('触发描述'), {
        target: { value: '接口契约校验规范' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '保存 SKILL.md' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('save_local_skill', {
          name: 'api-contract',
          description: '接口契约校验规范',
          body: expect.stringContaining('## 目标'),
          workspaceRoot: '/Users/dev/claw-client',
        });
      });
      const saveCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === 'save_local_skill');
      const savedBody = (saveCall?.[1] as { body: string }).body;
      expect(savedBody.trimStart().startsWith('---')).toBe(false);

      // 2. 编辑已有 Skill
      fireEvent.click(screen.getByRole('button', { name: /编辑 Skill/ }));
      const editDialog = await screen.findByRole('dialog');
      fireEvent.change(within(editDialog).getByLabelText('触发描述'), {
        target: { value: '更新后的契约校验规范' },
      });
      fireEvent.click(within(editDialog).getByRole('button', { name: '保存修改' }));
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith(
          'save_local_skill',
          expect.objectContaining({
            description: '更新后的契约校验规范',
          }),
        );
      });

      // 3. 删除 Skill 需二次确认
      fireEvent.click(screen.getByRole('button', { name: /删除 Skill/ }));
      expect(deletedPaths).toEqual([]);
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除' }));
      await waitFor(() => {
        expect(deletedPaths).toHaveLength(1);
      });

      // 4. 切回 Agent 角色 Tab 同步更新 activeNavView（Radix TabsTrigger 在 mouseDown 切换）
      const agentsTab = screen.getByRole('tab', { name: /Agent 角色/ });
      fireEvent.mouseDown(agentsTab, { button: 0 });
      fireEvent.click(agentsTab);
      await waitFor(() => {
        expect(useWorkstationStore.getState().activeNavView).toBe('agents');
      });
    });
  });

  describe('KnowledgeView', () => {
    beforeEach(() => {
      useKnowledgeStore.setState({
        knowledgeBases: DEMO_KBS,
        documentsByKb: { kb_1: DEMO_DOCS },
        selectedKbIds: ['kb_1'],
        hydrated: true,
      });
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'list_kb_documents') return DEMO_DOCS;
        if (cmd === 'list_knowledge_bases') return DEMO_KBS;
        if (cmd === 'search_knowledge_base') return DEMO_HITS;
        if (cmd === 'create_knowledge_base') {
          const a = args as { name: string; description: string; embeddingModel: string | null };
          return {
            id: 'kb_new',
            name: a.name,
            description: a.description,
            embeddingModel: a.embeddingModel,
            documentCount: 0,
            chunkCount: 0,
            createdAt: 3000,
            updatedAt: 3000,
          };
        }
        if (cmd === 'ingest_kb_paths') {
          return [
            {
              id: 'doc_2',
              kbId: 'kb_1',
              title: 'AGENTS.md',
              sourcePath: '/Users/dev/claw-client/AGENTS.md',
              mimeType: 'text/markdown',
              chunkCount: 1,
              sizeBytes: 512,
              createdAt: 4000,
            },
          ];
        }
        return undefined;
      });
    });

    it('展示文档列表、收口导入按钮、切库清空检索结果、仅展示真实本地检索引擎 local-hybrid-fts5', async () => {
      const secondKb: KnowledgeBase = {
        id: 'kb_2',
        name: '产品设计规范',
        description: '视觉与交互规范',
        embeddingModel: 'local-hybrid-fts5',
        documentCount: 0,
        chunkCount: 0,
        createdAt: 1500,
        updatedAt: 2500,
      };
      useKnowledgeStore.setState({
        knowledgeBases: [...DEMO_KBS, secondKb],
        documentsByKb: { kb_1: DEMO_DOCS, kb_2: [] },
        selectedKbIds: ['kb_1'],
        hydrated: true,
      });

      render(<KnowledgeView />);

      expect(screen.getAllByText('Claw 工程手册').length).toBeGreaterThan(0);
      expect(screen.getByText('architecture.md')).toBeInTheDocument();

      // 混合检索测试台
      fireEvent.change(
        screen.getByPlaceholderText(/输入自然语言问题或关键词/),
        { target: { value: '审批门禁' } },
      );
      fireEvent.click(screen.getByRole('button', { name: '检索测试' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('search_knowledge_base', {
          kbIds: ['kb_1'],
          query: '审批门禁',
          topK: 6,
        });
      });
      expect(await screen.findByText('3.45')).toBeInTheDocument();
      expect(screen.getByText(/支持只读、询问/)).toBeInTheDocument();

      // 切换左侧知识库时自动清空 lastSearchHits
      fireEvent.click(screen.getByRole('button', { name: /^产品设计规范/ }));
      await waitFor(() => {
        expect(useKnowledgeStore.getState().lastSearchHits).toEqual([]);
        expect(screen.queryByText('3.45')).not.toBeInTheDocument();
      });

      // 新建知识库弹窗仅诚实展示 local-hybrid-fts5，无误导性远程向量选项
      fireEvent.click(screen.getByRole('button', { name: '新建知识库' }));
      const createDialog = screen.getByRole('dialog');
      expect(within(createDialog).getByText('local-hybrid-fts5')).toBeInTheDocument();
      expect(within(createDialog).queryByText(/nomic-embed-text/)).not.toBeInTheDocument();
      expect(within(createDialog).queryByText(/text-embedding-3-small/)).not.toBeInTheDocument();
      fireEvent.click(within(createDialog).getByRole('button', { name: '取消' }));

      // 切回 kb_1 并通过收口后的「导入文件」触发导入
      fireEvent.click(screen.getByRole('button', { name: /^Claw 工程手册/ }));
      fireEvent.click(screen.getByRole('button', { name: '导入文件' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: '开始切片索引' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('ingest_kb_paths', {
          kbId: 'kb_1',
          paths: ['/Users/dev/claw-client/AGENTS.md', '/Users/dev/claw-client/README.md'],
        });
      });
    });
  });

  describe('MemoryView', () => {
    beforeEach(() => {
      useMemoriesStore.setState({ memories: DEMO_MEMORIES, hydrated: true });
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'save_memory') {
          const input = (args as { input: Record<string, unknown> }).input;
          return {
            id: 'mem_created',
            scope: input.scope,
            workspaceId: input.workspaceId ?? null,
            category: input.category,
            content: input.content,
            enabled: true,
            createdAt: 5000,
            updatedAt: 5000,
          };
        }
        if (cmd === 'update_memory') {
          const input = (args as { input: Record<string, unknown> }).input;
          const prev = useMemoriesStore.getState().memories.find((m) => m.id === input.id)!;
          return { ...prev, ...input, updatedAt: 6000 };
        }
        if (cmd === 'toggle_memory_pin') {
          const a = args as { id: string; pinned: boolean };
          const prev = useMemoriesStore.getState().memories.find((m) => m.id === a.id)!;
          return { ...prev, pinned: a.pinned, updatedAt: 6500 };
        }
        if (cmd === 'delete_memory') return undefined;
        return undefined;
      });
    });

    it('支持范围筛选、内联新增、持久化置顶、开关切换、内联编辑与无工作区作用域拦截', async () => {
      render(<MemoryView />);

      expect(screen.getByText('默认使用中文回复并保持严格 TypeScript 类型')).toBeInTheDocument();
      expect(screen.getByText('知识库采用本机 SQLite FTS5 混合检索架构')).toBeInTheDocument();

      // 持久化置顶调用 togglePin(id, true)
      fireEvent.click(screen.getByRole('button', { name: '置顶记忆 mem_1' }));
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('toggle_memory_pin', {
          id: 'mem_1',
          pinned: true,
        });
      });

      // 按全局筛选
      fireEvent.click(screen.getByRole('button', { name: '全局记忆' }));
      expect(screen.queryByText('知识库采用本机 SQLite FTS5 混合检索架构')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '全部' }));

      // 内联新增
      fireEvent.change(screen.getByLabelText('记忆内容'), {
        target: { value: '优先使用 pnpm 管理依赖' },
      });
      fireEvent.click(screen.getByRole('button', { name: '新增记忆' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('save_memory', {
          input: expect.objectContaining({
            scope: 'global',
            category: 'preference',
            content: '优先使用 pnpm 管理依赖',
          }),
        });
      });
      expect(await screen.findByText('优先使用 pnpm 管理依赖')).toBeInTheDocument();

      // 切换开关
      fireEvent.click(screen.getByLabelText('启用记忆 mem_1'));
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('update_memory', {
          input: { id: 'mem_1', enabled: false },
        });
      });

      // 内联编辑
      fireEvent.click(screen.getByLabelText('编辑记忆 mem_1'));
      fireEvent.change(screen.getByLabelText('编辑记忆内容'), {
        target: { value: '始终使用中文和严格 TS 类型' },
      });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('update_memory', {
          input: expect.objectContaining({
            id: 'mem_1',
            content: '始终使用中文和严格 TS 类型',
          }),
        });
      });

      // 无工作区时禁止切换到 workspace 作用域并给出提示
      act(() => {
        useWorkspacesStore.setState({ workspaces: [], activeWorkspaceId: null });
      });
      fireEvent.click(screen.getByRole('button', { name: '当前工作区' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/未绑定激活工作区/);
    });
  });

  describe('AutomationsView', () => {
    beforeEach(() => {
      executeAutomationTaskMock.mockReset();
      useAutomationsStore.setState({
        tasks: DEMO_TASKS,
        runs: DEMO_RUNS,
        hydrated: true,
      });
      useAgentsStore.setState({ profiles: DEMO_AGENTS, hydrated: true });
      mockedInvoke.mockImplementation(async (cmd, args) => {
        if (cmd === 'list_configured_providers') return [];
        if (cmd === 'list_custom_providers') return [];
        if (cmd === 'list_automations') return DEMO_TASKS;
        if (cmd === 'list_automation_runs') return DEMO_RUNS;
        if (cmd === 'get_conversation') {
          const id = (args as { id: string }).id;
          return {
            id,
            title: '每日仓库巡检 · 自动执行',
            model: 'claude-sonnet-4-6',
            system_prompt: null,
            thinking_enabled: 0,
            thinking_budget: null,
            workspace_id: 'ws_1',
            agent_profile_id: 'agent_arch',
            created_at: 2000,
            updated_at: 3200,
          };
        }
        if (cmd === 'list_messages') {
          return [
            {
              id: 'msg_auto_1',
              conversation_id: 'conv_auto_live',
              parent_id: null,
              role: 'assistant',
              content: JSON.stringify([{ type: 'text', text: '真实巡检报告正文' }]),
              thinking: null,
              tool_calls: null,
              tool_results: null,
              model: 'claude-sonnet-4-6',
              usage: null,
              created_at: 3000,
            },
          ];
        }
        if (cmd === 'upsert_automation') {
          const input = (args as { input: Record<string, unknown> }).input;
          return {
            id: 'auto_new',
            ...input,
            lastRunAt: null,
            nextRunAt: 9000,
            lastStatus: null,
            createdAt: 5000,
            updatedAt: 5000,
          };
        }
        return undefined;
      });
    });

    it('展示任务卡片与运行时间线，点击立即运行调用真实 executeAutomationTask 并可跳转关联会话', async () => {
      executeAutomationTaskMock.mockResolvedValue({
        ok: true,
        summary: '真实 Agent 巡检完成：全部检查通过',
        conversationId: 'conv_auto_live',
      });

      render(<AutomationsView />);

      expect(screen.getAllByText('每日仓库巡检').length).toBeGreaterThan(0);
      expect(screen.getByText('工作日 09:00')).toBeInTheDocument();
      expect(screen.getByText('0 9 * * 1-5')).toBeInTheDocument();
      expect(screen.getByText('仓库无未提交冲突，全部单测绿灯。')).toBeInTheDocument();

      // 立即运行调用真实 executeAutomationTask
      fireEvent.click(screen.getByRole('button', { name: '立即运行' }));
      await waitFor(() => {
        expect(executeAutomationTaskMock).toHaveBeenCalledWith(DEMO_TASKS[0]);
        expect(screen.getByRole('status')).toHaveTextContent(
          '真实 Agent 巡检完成：全部检查通过',
        );
      });

      // 点击打开关联会话可真正跳转到 chat 并载入对话
      fireEvent.click(screen.getByRole('button', { name: /打开关联会话/ }));
      await waitFor(() => {
        expect(useWorkstationStore.getState().activeNavView).toBe('chat');
        expect(useConversationsStore.getState().currentId).toBe('conv_auto_live');
      });

      // 新建自动化并选择快捷预设
      fireEvent.click(screen.getByRole('button', { name: '新建自动化' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('任务名称'), {
        target: { value: '下班前提交检查' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '工作日 18:00' }));
      fireEvent.change(within(dialog).getByLabelText('定时执行指令 (Prompt)'), {
        target: { value: '检查未提交文件并提示' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: '创建任务' }));

      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('upsert_automation', {
          input: expect.objectContaining({
            name: '下班前提交检查',
            cronExpr: '0 18 * * 1-5',
            prompt: '检查未提交文件并提示',
          }),
        });
      });
    });
  });

  describe('AnalyticsView', () => {
    beforeEach(() => {
      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'get_usage_analytics') return DEMO_ANALYTICS;
        return undefined;
      });
    });

    it('渲染 4 个 KPI 卡片（含修正后的缓存命中率公式）、可键盘聚焦 SVG 趋势图并支持切换时间范围与表格排序高亮', async () => {
      render(<AnalyticsView />);

      expect(await screen.findByText('160.0k')).toBeInTheDocument();
      expect(screen.getAllByText('24').length).toBeGreaterThanOrEqual(2);
      expect(screen.getByText('30.0k')).toBeInTheDocument();
      // 30_000 / (120_000 + 30_000) = 20.0%
      expect(screen.getByText(/缓存命中率 20\.0%/)).toBeInTheDocument();
      expect(screen.getByRole('img', { name: '每日 Input 与 Output Token 柱状图' })).toBeInTheDocument();
      expect(screen.getByText('Claude Sonnet 4.6')).toBeInTheDocument();
      expect(screen.getByText('MiniMax M2.7')).toBeInTheDocument();

      // SVG 柱状图支持键盘焦点展示当日明细
      const firstBar = screen.getByRole('button', { name: /2026-12-26/ });
      expect(firstBar).toHaveAttribute('tabindex', '0');
      fireEvent.focus(firstBar);
      expect(screen.getByText('2026-12-26')).toBeInTheDocument();

      // 切换时间范围（全部传 undefined）
      fireEvent.click(screen.getByRole('button', { name: '近 30 天' }));
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('get_usage_analytics', { days: 30 });
      });

      fireEvent.click(screen.getByRole('button', { name: '全部' }));
      await waitFor(() => {
        expect(mockedInvoke).toHaveBeenCalledWith('get_usage_analytics');
      });

      // 点击表头排序切换并验证 aria-sort 高亮升降序
      const requestsBtn = screen.getByRole('button', { name: /请求数/ });
      const requestsTh = requestsBtn.closest('th');
      expect(requestsTh).toHaveAttribute('aria-sort', 'none');
      fireEvent.click(requestsBtn);
      expect(requestsTh).toHaveAttribute('aria-sort', 'descending');
      fireEvent.click(requestsBtn);
      expect(requestsTh).toHaveAttribute('aria-sort', 'ascending');
      const rows = screen.getAllByRole('row');
      expect(rows.length).toBeGreaterThan(2);
    });
  });
});
