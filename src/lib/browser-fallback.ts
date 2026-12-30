/**
 * 浏览器演示降级数据层 (Claw 2.0)
 *
 * 当应用运行在 `vite dev` / `vite preview` / Playwright 浏览器环境（无 Tauri Rust 后端）时，
 * 提供完整、有状态、可增删改查的 Claw 2.0 工作台模拟后端：
 * - 2 个工作区（含 AGENTS.md、Git 状态与虚拟文件树）
 * - 4 个 Agent Profile
 * - 6 个原生 SKILL.md 技能
 * - 1 个预置知识库（3 篇可全文检索文档）
 * - 4 条长期记忆
 * - 2 个定时自动化任务与运行历史
 * - 7 / 30 / 60 天真实比例用量统计
 * - 预置会话、Artifacts、文件 Checkpoints 与 MCP Catalog
 */

import type { CustomProvider, CustomProviderInput, CustomProviderPatch } from '@/stores/customProviders';
import type { PromptPreset } from '@/stores/prompts';
import type { Conversation, Message, NewConversationInput, NewMessageInput, UpdateConversationInput } from '@/types/conversation';
import type { McpServer, McpServerInput, McpServerStatus, McpServerUpdateInput, McpTool, McpToolCallInput, McpToolCallResult } from '@/types/mcp';
import type {
  AgentProfile,
  AgentProfileInput,
  ArtifactInput,
  ArtifactItem,
  AutomationInput,
  AutomationRun,
  AutomationRunInput,
  AutomationTask,
  EditFilePatchInput,
  EditFilePatchResult,
  ExtractedAttachment,
  FileCheckpoint,
  FileTreeNode,
  FindFilesInput,
  FindFilesResult,
  GitStatusResult,
  GrepSearchInput,
  GrepSearchResult,
  KbDocument,
  KbSearchHit,
  KnowledgeBase,
  LocalModelDiscovery,
  McpCatalogEntry,
  McpPrompt,
  McpResource,
  McpResourceContent,
  MemoryEntry,
  MemoryInput,
  MemoryUpdateInput,
  MessageSearchHit,
  RevertCheckpointResult,
  RunShellInput,
  ShellExecResult,
  ShellOutputEvent,
  SkillSummary,
  UsageAnalytics,
  WebFetchResult,
  WebSearchHit,
  Workspace,
  WorkspaceContext,
  WorkspaceInput,
  WorkspaceUpdateInput,
} from '@/types/workstation';
import { BROWSER_DEMO_API_KEY } from '@/lib/tauri-bridge';
import { now, uuid } from '@/lib/utils';

type EventEmitter = <T>(eventName: string, payload: T) => void;

export { BROWSER_DEMO_API_KEY };

interface VirtualFile {
  path: string;
  content: string;
  updatedAt: number;
}

interface StoredCheckpoint extends FileCheckpoint {
  previousContent: string | null;
}

interface DemoKbChunk {
  chunkId: string;
  kbId: string;
  documentId: string;
  documentTitle: string;
  sourcePath: string;
  chunkIndex: number;
  content: string;
}

interface BrowserDemoState {
  apiKeys: Record<string, string>;
  conversations: Conversation[];
  messages: Message[];
  prompts: PromptPreset[];
  customProviders: CustomProvider[];
  mcpServers: McpServer[];
  workspaces: Workspace[];
  agentProfiles: AgentProfile[];
  skills: SkillSummary[];
  skillBodies: Record<string, string>;
  artifacts: ArtifactItem[];
  knowledgeBases: KnowledgeBase[];
  kbDocuments: KbDocument[];
  kbChunks: DemoKbChunk[];
  memories: MemoryEntry[];
  automations: AutomationTask[];
  automationRuns: AutomationRun[];
  checkpoints: StoredCheckpoint[];
  virtualFiles: Record<string, VirtualFile>;
}

const STORAGE_KEY = 'claw.browser-demo.v2';
let cachedState: BrowserDemoState | null = null;

function createSeedState(): BrowserDemoState {
  const ts = now();
  const dayMs = 24 * 60 * 60 * 1000;

  const wsMainId = 'ws_claw_workstation';
  const wsDocsId = 'ws_design_system';
  const wsMainRoot = '/Users/demo/projects/claw-client';
  const wsDocsRoot = '/Users/demo/projects/design-system';

  const conv1Id = 'conv_demo_architecture';
  const conv2Id = 'conv_demo_debugging';

  const kbId = 'kb_claw_handbook';
  const kbDoc1Id = 'kbdoc_arch';
  const kbDoc2Id = 'kbdoc_ipc';
  const kbDoc3Id = 'kbdoc_safety';

  const auto1Id = 'auto_daily_health';
  const auto2Id = 'auto_weekly_deps';

  const mcpFsId = 'mcp_demo_fs';
  const mcpCtxId = 'mcp_demo_ctx7';

  const virtualFiles: Record<string, VirtualFile> = {
    [`${wsMainRoot}/AGENTS.md`]: {
      path: `${wsMainRoot}/AGENTS.md`,
      updatedAt: ts - dayMs,
      content: `# Claw 2.0 Engineering Rules\n\n- 严格 TypeScript：禁止裸 any，公共函数补充 JSDoc。\n- 所有写文件和 Shell 命令必须遵守工作区审批策略。\n- 提交前必须通过 pnpm typecheck && pnpm lint && pnpm test:run。\n`,
    },
    [`${wsMainRoot}/README.md`]: {
      path: `${wsMainRoot}/README.md`,
      updatedAt: ts - 2 * dayMs,
      content: `# Claw 2.0 Local Agent Workstation\n\n本地自主 AI Agent 工作台，集成多模型流式对话、代码工作区、Artifacts 画布、本地 RAG 知识库与定时自动化。\n`,
    },
    [`${wsMainRoot}/src/lib/chat-engine.ts`]: {
      path: `${wsMainRoot}/src/lib/chat-engine.ts`,
      updatedAt: ts - 3600_000,
      content: `export const MAX_TOOL_ROUNDS = 25;\nexport async function* runChatTurn() {\n  // Autonomous multi-round tool & subagent loop\n}\n`,
    },
    [`${wsMainRoot}/src/stores/workstation.ts`]: {
      path: `${wsMainRoot}/src/stores/workstation.ts`,
      updatedAt: ts - 1800_000,
      content: `export const useWorkstationStore = () => ({ activeNavView: 'chat', rightCanvasTab: 'artifacts' });\n`,
    },
    [`${wsMainRoot}/package.json`]: {
      path: `${wsMainRoot}/package.json`,
      updatedAt: ts - 7200_000,
      content: `{\n  "name": "claw-client",\n  "version": "2.0.0",\n  "scripts": {\n    "dev": "vite",\n    "test:run": "vitest run"\n  }\n}\n`,
    },
    [`${wsDocsRoot}/CLAUDE.md`]: {
      path: `${wsDocsRoot}/CLAUDE.md`,
      updatedAt: ts - 3 * dayMs,
      content: `# Design System Guidelines\n\n- 使用语义化 Design Tokens，避免硬编码色值。\n- 所有交互组件必须满足 WCAG AA 对比度与键盘焦点可达。\n`,
    },
    [`${wsDocsRoot}/tokens/colors.css`]: {
      path: `${wsDocsRoot}/tokens/colors.css`,
      updatedAt: ts - 4 * dayMs,
      content: `:root {\n  --surface-canvas: #fafaf9;\n  --accent-primary: #2563eb;\n}\n`,
    },
  };

  const skillBodies: Record<string, string> = {
    '/Users/demo/.claw/skills/code-review/SKILL.md': `---\nname: code-review\ndescription: 结构化代码审查清单：正确性、安全边界、性能与可维护性\n---\n\n# Code Review Skill\n1. 先验证类型契约与边界条件，再评估性能。\n2. 每个问题标注严重级（P0/P1/P2）与可执行修改建议。\n`,
    [`${wsMainRoot}/.claw/skills/react-architecture/SKILL.md`]: `---\nname: react-architecture\ndescription: React 19 + Zustand 细粒度 selector 与渲染性能优化约定\n---\n\n# React Architecture Skill\n- Zustand 始终使用单字段 selector，避免整 store 订阅造成流式卡顿。\n- 列表消息项用 React.memo 隔离重绘。\n`,
    [`${wsMainRoot}/.claw/skills/rust-tauri-ipc/SKILL.md`]: `---\nname: rust-tauri-ipc\ndescription: Tauri 2 Rust Command 契约、serde camelCase 与安全路径沙箱规范\n---\n\n# Rust Tauri IPC Skill\n- 新结构体使用 #[serde(rename_all = "camelCase")]。\n- 所有本地文件写入自动生成 FileCheckpoint 以便一键回滚。\n`,
    '/Users/demo/.claw/skills/release-notes/SKILL.md': `---\nname: release-notes\ndescription: 基于 Conventional Commits 自动归类发布说明与升级指南\n---\n\n# Release Notes Skill\n按 feat / fix / perf / breaking 分组输出中英双语变更日志。\n`,
    '/Users/demo/.claude/skills/sql-optimization/SKILL.md': `---\nname: sql-optimization\ndescription: SQLite WAL 模式、索引设计与 FTS5 全文检索调优指南\n---\n\n# SQL Optimization Skill\n- 写多读多场景启用 PRAGMA journal_mode=WAL。\n- FTS5 使用 bm25() 排名并限制 snippet 窗口长度。\n`,
    '/Users/demo/.claw/skills/mermaid-diagrams/SKILL.md': `---\nname: mermaid-diagrams\ndescription: 高可读性 Mermaid 架构图、时序图与状态机绘制规范\n---\n\n# Mermaid Diagrams Skill\n- 含括号或特殊符号的节点标签一律使用双引号包裹。\n- 优先使用 flowchart LR/TD 与 sequenceDiagram。\n`,
  };

  const skills: SkillSummary[] = [
    {
      id: 'skill_code_review',
      name: 'code-review',
      description: '结构化代码审查清单：正确性、安全边界、性能与可维护性',
      source: 'global',
      path: '/Users/demo/.claw/skills/code-review/SKILL.md',
      updatedAt: ts - dayMs,
    },
    {
      id: 'skill_react_arch',
      name: 'react-architecture',
      description: 'React 19 + Zustand 细粒度 selector 与渲染性能优化约定',
      source: 'workspace',
      path: `${wsMainRoot}/.claw/skills/react-architecture/SKILL.md`,
      updatedAt: ts - 12 * 3600_000,
    },
    {
      id: 'skill_tauri_ipc',
      name: 'rust-tauri-ipc',
      description: 'Tauri 2 Rust Command 契约、serde camelCase 与安全路径沙箱规范',
      source: 'workspace',
      path: `${wsMainRoot}/.claw/skills/rust-tauri-ipc/SKILL.md`,
      updatedAt: ts - 6 * 3600_000,
    },
    {
      id: 'skill_release_notes',
      name: 'release-notes',
      description: '基于 Conventional Commits 自动归类发布说明与升级指南',
      source: 'global',
      path: '/Users/demo/.claw/skills/release-notes/SKILL.md',
      updatedAt: ts - 3 * dayMs,
    },
    {
      id: 'skill_sql_opt',
      name: 'sql-optimization',
      description: 'SQLite WAL 模式、索引设计与 FTS5 全文检索调优指南',
      source: 'claude',
      path: '/Users/demo/.claude/skills/sql-optimization/SKILL.md',
      updatedAt: ts - 4 * dayMs,
    },
    {
      id: 'skill_mermaid',
      name: 'mermaid-diagrams',
      description: '高可读性 Mermaid 架构图、时序图与状态机绘制规范',
      source: 'global',
      path: '/Users/demo/.claw/skills/mermaid-diagrams/SKILL.md',
      updatedAt: ts - 2 * dayMs,
    },
  ];

  const kbChunks: DemoKbChunk[] = [
    {
      chunkId: 'chunk_arch_1',
      kbId,
      documentId: kbDoc1Id,
      documentTitle: 'architecture-overview.md',
      sourcePath: `${wsMainRoot}/docs/architecture-overview.md`,
      chunkIndex: 0,
      content:
        'Claw 2.0 采用 Tauri 2 Rust 内核 + React 19 工作台双层架构。核心执行循环 runChatTurn 支持 25 轮自主工具调用、审批门禁（read-only / ask / workspace-auto / full-auto）和嵌套子代理分派（spawn_subagent）。',
    },
    {
      chunkId: 'chunk_arch_2',
      kbId,
      documentId: kbDoc1Id,
      documentTitle: 'architecture-overview.md',
      sourcePath: `${wsMainRoot}/docs/architecture-overview.md`,
      chunkIndex: 1,
      content:
        '右侧画布（Right Canvas）聚合 Files、Artifacts、Terminal、Checkpoints、Diff 与 Inspector 六个面板，支持 HTML/React/SVG/Mermaid 实时渲染与一键回滚。',
    },
    {
      chunkId: 'chunk_ipc_1',
      kbId,
      documentId: kbDoc2Id,
      documentTitle: 'ipc-contract.md',
      sourcePath: `${wsMainRoot}/docs/ipc-contract.md`,
      chunkIndex: 0,
      content:
        'Rust 与 TypeScript 通过强类型 Tauri IPC 契约通信：新增命令统一使用 camelCase JSON，流式终端通过 shell-output 事件推送实时 stdout/stderr，定时任务通过 automation-due 唤醒执行。',
    },
    {
      chunkId: 'chunk_safety_1',
      kbId,
      documentId: kbDoc3Id,
      documentTitle: 'agent-safety-policy.md',
      sourcePath: `${wsMainRoot}/docs/agent-safety-policy.md`,
      chunkIndex: 0,
      content:
        '安全策略默认最小权限：只读工具（read_file、grep_search、find_files、kb_search）自动放行；写文件与 Shell 命令在 ask 模式下暂停并弹出审批卡片，edit_file_patch 自动落盘 FileCheckpoint 支持一键还原。',
    },
  ];

  const demoMermaid = `flowchart LR
  User["User / Spotlight"] --> Engine["Agent 2.0 Engine (25 rounds)"]
  Engine --> Gate{"Approval Gate"}
  Gate -->|"read-only / approved"| Tools["13 Local Tools + MCP 2025"]
  Engine --> Sub["spawn_subagent"]
  Tools --> Canvas["Right Canvas (Files / Artifacts / Terminal / Checkpoints)"]
  Engine --> RAG["SQLite FTS5 Knowledge Base + Memory"]`;

  const demoHtmlArtifact = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; padding: 24px; background: #0f172a; color: #f8fafc; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; }
    .kpi { font-size: 28px; font-weight: 700; color: #38bdf8; }
    .label { font-size: 12px; color: #94a3b8; margin-top: 4px; }
  </style>
</head>
<body>
  <h2 style="margin-top:0">Claw 2.0 Runtime Telemetry</h2>
  <div class="grid">
    <div class="card"><div class="kpi">13</div><div class="label">Native Agent Tools</div></div>
    <div class="card"><div class="kpi">25</div><div class="label">Max Autonomous Rounds</div></div>
    <div class="card"><div class="kpi">100%</div><div class="label">Checkpoint Rollback Coverage</div></div>
  </div>
</body>
</html>`;

  return {
    apiKeys: {
      anthropic: BROWSER_DEMO_API_KEY,
      openai: BROWSER_DEMO_API_KEY,
      minimaxi: BROWSER_DEMO_API_KEY,
      deepseek: BROWSER_DEMO_API_KEY,
    },
    conversations: [
      {
        id: conv1Id,
        title: 'Claw 2.0 架构评审与画布联动',
        model: 'claude-sonnet-4-6',
        system_prompt: null,
        thinking_enabled: 1,
        thinking_budget: 10_000,
        workspace_id: wsMainId,
        agent_profile_id: 'agent_architect',
        approval_mode: 'ask',
        pinned: 1,
        tags: JSON.stringify(['architecture', 'claw-2.0']),
        created_at: ts - 2 * 3600_000,
        updated_at: ts - 300_000,
      },
      {
        id: conv2Id,
        title: '排查 FTS5 知识库中文分词召回',
        model: 'gpt-5',
        system_prompt: null,
        thinking_enabled: 0,
        thinking_budget: null,
        workspace_id: wsMainId,
        agent_profile_id: 'agent_auditor',
        approval_mode: 'workspace-auto',
        pinned: 0,
        tags: JSON.stringify(['rag', 'sqlite']),
        created_at: ts - dayMs,
        updated_at: ts - 4 * 3600_000,
      },
    ],
    messages: [
      {
        id: 'msg_demo_u1',
        conversation_id: conv1Id,
        parent_id: null,
        role: 'user',
        content: JSON.stringify([
          {
            type: 'text',
            text: '梳理一下 Claw 2.0 的核心 Agent 执行链路，并画一张架构流程图。',
          },
        ]),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        attachments: null,
        model: null,
        usage: null,
        created_at: ts - 2 * 3600_000,
      },
      {
        id: 'msg_demo_a1',
        conversation_id: conv1Id,
        parent_id: 'msg_demo_u1',
        role: 'assistant',
        content: JSON.stringify([
          {
            type: 'thinking',
            thinking:
              '先检索工作区文档和知识库确认 Agent 2.0 的审批门禁与子代理模型，再输出简洁架构图。',
          },
          {
            type: 'tool_use',
            id: 'tu_demo_1',
            name: 'kb_search',
            input: { query: 'Agent 2.0 审批门禁' },
          },
          {
            type: 'tool_result',
            tool_use_id: 'tu_demo_1',
            content: JSON.stringify([kbChunks[0], kbChunks[3]], null, 2),
            is_error: false,
          },
          {
            type: 'text',
            text: `Claw 2.0 核心链路分为 **输入上下文装配 → 多轮自主执行 → 审批与安全回滚 → 画布实时呈现** 四层：\n\n1. **上下文自动注入**：按工作区自动装载 \`AGENTS.md\`、已启用的长期记忆与所选 \`SKILL.md\`。\n2. **25 轮自主执行**：支持 13 个内置工具 + MCP 2025（Local / Streamable HTTP / SSE）+ 嵌套 \`spawn_subagent\`。\n3. **精细审批与回滚**：读操作默认放行，写文件自动生成 \`FileCheckpoint\` 并可在右侧画布一键回滚。\n\n\`\`\`mermaid title="Claw 2.0 Execution Architecture"\n${demoMermaid}\n\`\`\``,
          },
        ]),
        thinking:
          '先检索工作区文档和知识库确认 Agent 2.0 的审批门禁与子代理模型，再输出简洁架构图。',
        tool_calls: JSON.stringify([
          {
            type: 'tool_use',
            id: 'tu_demo_1',
            name: 'kb_search',
            input: { query: 'Agent 2.0 审批门禁' },
          },
        ]),
        tool_results: null,
        attachments: null,
        model: 'claude-sonnet-4-6',
        usage: JSON.stringify({
          input_tokens: 1840,
          output_tokens: 612,
          cache_read_input_tokens: 512,
        }),
        created_at: ts - 2 * 3600_000 + 4000,
      },
      {
        id: 'msg_demo_u2',
        conversation_id: conv2Id,
        parent_id: null,
        role: 'user',
        content: JSON.stringify([
          { type: 'text', text: 'SQLite FTS5 对中英文混排文档应该怎么配置 tokenizer？' },
        ]),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        attachments: null,
        model: null,
        usage: null,
        created_at: ts - dayMs,
      },
      {
        id: 'msg_demo_a2',
        conversation_id: conv2Id,
        parent_id: 'msg_demo_u2',
        role: 'assistant',
        content: JSON.stringify([
          {
            type: 'text',
            text: '推荐使用 `trigram` tokenizer 配合短语降级（< 3 字符走 `LIKE` 或按词切分混合打分），无需额外编译 C 分词扩展即可在 Tauri 跨平台桌面包中零依赖支持中文检索。',
          },
        ]),
        thinking: null,
        tool_calls: null,
        tool_results: null,
        attachments: null,
        model: 'gpt-5',
        usage: JSON.stringify({ input_tokens: 420, output_tokens: 198 }),
        created_at: ts - dayMs + 3000,
      },
    ],
    prompts: [
      {
        id: 'preset_general',
        name: '通用助手',
        content: '你是一个乐于助人的助手。请简洁、准确地回答用户的问题。',
        builtin: 1,
        created_at: ts - 7 * dayMs,
      },
      {
        id: 'preset_review',
        name: '代码审查',
        content:
          '你是一位资深代码审查专家。请仔细阅读用户提交的代码，指出潜在的 bug、性能问题、安全隐患与改进建议。',
        builtin: 1,
        created_at: ts - 7 * dayMs,
      },
    ],
    customProviders: [],
    mcpServers: [
      {
        id: mcpFsId,
        name: 'Filesystem',
        transport: 'local-command',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', wsMainRoot],
        workingDirectory: wsMainRoot,
        envKeys: [],
        timeoutSecs: 60,
        enabled: true,
        status: {
          serverId: mcpFsId,
          phase: 'ready',
          serverName: 'filesystem-server',
          serverVersion: '1.2.0',
          supportsTools: true,
          toolCount: 2,
          lastCheckedAt: ts - 600_000,
        },
        tools: [
          {
            serverId: mcpFsId,
            serverName: 'Filesystem',
            originalName: 'read_multiple_files',
            runtimeName: `mcp__${mcpFsId}__read_multiple_files`,
            description: 'Read multiple files in one batch from allowed workspace roots',
            inputSchema: {
              type: 'object',
              properties: { paths: { type: 'array', items: { type: 'string' } } },
              required: ['paths'],
            },
            enabled: true,
            discoveredAt: ts - 600_000,
          },
          {
            serverId: mcpFsId,
            serverName: 'Filesystem',
            originalName: 'directory_tree',
            runtimeName: `mcp__${mcpFsId}__directory_tree`,
            description: 'Return recursive JSON tree for a directory',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
            enabled: true,
            discoveredAt: ts - 600_000,
          },
        ],
        createdAt: ts - 3 * dayMs,
        updatedAt: ts - 600_000,
      },
      {
        id: mcpCtxId,
        name: 'Context7 Docs (HTTP)',
        transport: 'streamable-http',
        command: '',
        args: [],
        url: 'https://mcp.context7.com/mcp',
        envKeys: [],
        headerKeys: ['CONTEXT7_API_KEY'],
        timeoutSecs: 45,
        enabled: true,
        status: {
          serverId: mcpCtxId,
          phase: 'ready',
          serverName: 'context7',
          serverVersion: '2025.03',
          supportsTools: true,
          toolCount: 1,
          lastCheckedAt: ts - 900_000,
        },
        tools: [
          {
            serverId: mcpCtxId,
            serverName: 'Context7 Docs (HTTP)',
            originalName: 'query_docs',
            runtimeName: `mcp__${mcpCtxId}__query_docs`,
            description: 'Fetch up-to-date framework documentation via Streamable HTTP MCP',
            inputSchema: {
              type: 'object',
              properties: {
                libraryId: { type: 'string' },
                query: { type: 'string' },
              },
              required: ['libraryId', 'query'],
            },
            enabled: true,
            discoveredAt: ts - 900_000,
          },
        ],
        createdAt: ts - 2 * dayMs,
        updatedAt: ts - 900_000,
      },
    ],
    workspaces: [
      {
        id: wsMainId,
        name: 'Claw 2.0 Workstation',
        rootPath: wsMainRoot,
        defaultModel: 'claude-sonnet-4-6',
        approvalMode: 'ask',
        createdAt: ts - 5 * dayMs,
        updatedAt: ts - 300_000,
      },
      {
        id: wsDocsId,
        name: 'Design System Docs',
        rootPath: wsDocsRoot,
        defaultModel: 'gpt-5',
        approvalMode: 'workspace-auto',
        createdAt: ts - 4 * dayMs,
        updatedAt: ts - dayMs,
      },
    ],
    agentProfiles: [
      {
        id: 'agent_architect',
        name: '全栈架构师',
        avatar: '🏗️',
        description: '擅长系统架构、跨层契约设计与多文件重构，默认开启代码读写与终端工具。',
        model: 'claude-sonnet-4-6',
        thinkingBudget: 10_000,
        systemPrompt:
          '你是一位务实的高级全栈架构师。回答问题先给出完整终态架构和边界取舍，再落实到精确的文件路径与类型契约。',
        enabledTools: [
          'read_file',
          'list_dir',
          'write_file',
          'edit_file',
          'grep_search',
          'find_files',
          'run_shell',
          'kb_search',
          'create_artifact',
          'spawn_subagent',
        ],
        mcpServerIds: [mcpFsId, mcpCtxId],
        skillNames: ['react-architecture', 'rust-tauri-ipc'],
        kbIds: [kbId],
        builtin: true,
        createdAt: ts - 6 * dayMs,
        updatedAt: ts - dayMs,
      },
      {
        id: 'agent_auditor',
        name: '代码审计专家',
        avatar: '🛡️',
        description: '专注安全漏洞、竞态条件、SQL 注入与权限边界审查（偏只读工具集）。',
        model: 'claude-opus-4-6',
        thinkingBudget: 16_000,
        systemPrompt:
          '你是一位顶级安全与代码审计专家。优先排查注入、路径穿越、越权和状态竞态，输出带行号证据的修复补丁。',
        enabledTools: ['read_file', 'list_dir', 'grep_search', 'find_files', 'kb_search'],
        mcpServerIds: [mcpFsId],
        skillNames: ['code-review', 'sql-optimization'],
        kbIds: [kbId],
        builtin: true,
        createdAt: ts - 6 * dayMs,
        updatedAt: ts - 2 * dayMs,
      },
      {
        id: 'agent_researcher',
        name: '深度研究员',
        avatar: '🔬',
        description: '结合联网检索、本地知识库与长期记忆输出带引用的研究简报与数据表。',
        model: 'gpt-5',
        thinkingBudget: 8_000,
        systemPrompt:
          '你是一位严谨的技术研究员。优先检索知识库与权威文档，所有关键结论都标注出处与适用边界。',
        enabledTools: ['web_search', 'web_fetch', 'kb_search', 'memory_save', 'create_artifact'],
        mcpServerIds: [mcpCtxId],
        skillNames: ['mermaid-diagrams'],
        kbIds: [kbId],
        builtin: true,
        createdAt: ts - 6 * dayMs,
        updatedAt: ts - 2 * dayMs,
      },
      {
        id: 'agent_ui_craft',
        name: '前端交互工程师',
        avatar: '🎨',
        description: '快速构建 HTML/React/SVG 交互原型并同步推送到 Artifacts 预览画布。',
        model: 'MiniMax-M2.7',
        thinkingBudget: 6_000,
        systemPrompt:
          '你是资深前端与 UI 交互工程师，优先交付可直接预览的高质感 Artifact（HTML/React/SVG），重视无障碍与微交互细节。',
        enabledTools: ['read_file', 'edit_file', 'create_artifact', 'web_fetch'],
        mcpServerIds: [],
        skillNames: ['react-architecture', 'mermaid-diagrams'],
        kbIds: [],
        builtin: false,
        createdAt: ts - 3 * dayMs,
        updatedAt: ts - dayMs,
      },
    ],
    skills,
    skillBodies,
    artifacts: [
      {
        id: 'art_demo_arch_mermaid',
        conversationId: conv1Id,
        messageId: 'msg_demo_a1',
        title: 'Claw 2.0 Execution Architecture',
        kind: 'mermaid',
        language: 'mermaid',
        content: demoMermaid,
        version: 1,
        createdAt: ts - 2 * 3600_000 + 4500,
      },
      {
        id: 'art_demo_telemetry_html',
        conversationId: conv1Id,
        messageId: 'msg_demo_a1',
        title: 'Claw 2.0 Runtime Telemetry',
        kind: 'html',
        language: 'html',
        content: demoHtmlArtifact,
        version: 1,
        createdAt: ts - 2 * 3600_000 + 5000,
      },
    ],
    knowledgeBases: [
      {
        id: kbId,
        name: 'Claw 2.0 架构与产品手册',
        description: '收录 Claw 2.0 IPC 契约、Agent 执行循环与安全审批策略文档（离线 FTS5 索引）。',
        embeddingModel: 'local-hybrid-fts5',
        documentCount: 3,
        chunkCount: kbChunks.length,
        createdAt: ts - 5 * dayMs,
        updatedAt: ts - 3600_000,
      },
    ],
    kbDocuments: [
      {
        id: kbDoc1Id,
        kbId,
        title: 'architecture-overview.md',
        sourcePath: `${wsMainRoot}/docs/architecture-overview.md`,
        mimeType: 'text/markdown',
        chunkCount: 2,
        sizeBytes: 4280,
        createdAt: ts - 5 * dayMs,
      },
      {
        id: kbDoc2Id,
        kbId,
        title: 'ipc-contract.md',
        sourcePath: `${wsMainRoot}/docs/ipc-contract.md`,
        mimeType: 'text/markdown',
        chunkCount: 1,
        sizeBytes: 6120,
        createdAt: ts - 4 * dayMs,
      },
      {
        id: kbDoc3Id,
        kbId,
        title: 'agent-safety-policy.md',
        sourcePath: `${wsMainRoot}/docs/agent-safety-policy.md`,
        mimeType: 'text/markdown',
        chunkCount: 1,
        sizeBytes: 3190,
        createdAt: ts - 3 * dayMs,
      },
    ],
    kbChunks,
    memories: [
      {
        id: 'mem_pref_ts',
        scope: 'global',
        workspaceId: null,
        category: 'preference',
        content: '默认使用中文交流，TypeScript 保持严格类型，绝不使用裸 any。',
        sourceConversationId: conv1Id,
        enabled: true,
        createdAt: ts - 6 * dayMs,
        updatedAt: ts - 2 * dayMs,
      },
      {
        id: 'mem_workflow_qa',
        scope: 'global',
        workspaceId: null,
        category: 'workflow',
        content: '完成代码改动后必须运行 typecheck、lint 和全量 vitest 单元测试确认零回归。',
        sourceConversationId: conv1Id,
        enabled: true,
        createdAt: ts - 5 * dayMs,
        updatedAt: ts - dayMs,
      },
      {
        id: 'mem_decision_canvas',
        scope: 'workspace',
        workspaceId: wsMainId,
        category: 'decision',
        content: '右侧可折叠画布统一承载 Files / Artifacts / Terminal / Checkpoints / Diff / Inspector 六个标签页。',
        sourceConversationId: conv1Id,
        enabled: true,
        createdAt: ts - 2 * dayMs,
        updatedAt: ts - 12 * 3600_000,
      },
      {
        id: 'mem_fact_rag',
        scope: 'workspace',
        workspaceId: wsMainId,
        category: 'fact',
        content: '本地知识库采用 SQLite FTS5 + 混合向量召回，无需外置向量数据库即可离线运行。',
        sourceConversationId: conv2Id,
        enabled: true,
        createdAt: ts - dayMs,
        updatedAt: ts - 3 * 3600_000,
      },
    ],
    automations: [
      {
        id: auto1Id,
        name: '每日仓库健康巡检',
        cronExpr: '0 9 * * 1-5',
        prompt: '检查当前工作区 git status、最近 24 小时改动与未决 TODO，生成一份简明早报。',
        workspaceId: wsMainId,
        agentProfileId: 'agent_architect',
        model: 'claude-sonnet-4-6',
        enabled: true,
        lastRunAt: ts - 5 * 3600_000,
        nextRunAt: ts + 19 * 3600_000,
        lastStatus: 'success',
        createdAt: ts - 5 * dayMs,
        updatedAt: ts - 5 * 3600_000,
      },
      {
        id: auto2Id,
        name: '每周依赖与安全变更摘要',
        cronExpr: '0 10 * * 1',
        prompt: '审计 package.json 与 Cargo.toml 关键依赖版本，梳理值得关注的安全补丁与升级风险。',
        workspaceId: wsMainId,
        agentProfileId: 'agent_auditor',
        model: 'claude-opus-4-6',
        enabled: true,
        lastRunAt: ts - 3 * dayMs,
        nextRunAt: ts + 4 * dayMs,
        lastStatus: 'success',
        createdAt: ts - 7 * dayMs,
        updatedAt: ts - 3 * dayMs,
      },
    ],
    automationRuns: [
      {
        id: 'arun_demo_1',
        automationId: auto1Id,
        status: 'success',
        startedAt: ts - 5 * 3600_000,
        finishedAt: ts - 5 * 3600_000 + 18_400,
        summary: '工作区干净，344 项单测通过，发现 1 处可优化的缓存键命名。',
        conversationId: conv1Id,
        errorMessage: null,
      },
      {
        id: 'arun_demo_2',
        automationId: auto2Id,
        status: 'success',
        startedAt: ts - 3 * dayMs,
        finishedAt: ts - 3 * dayMs + 24_100,
        summary: '检查了 28 个核心依赖，未发现高危 CVE，建议关注 Tauri 2.2 小版本更新。',
        conversationId: conv2Id,
        errorMessage: null,
      },
    ],
    checkpoints: [
      {
        id: 'cp_demo_1',
        conversationId: conv1Id,
        messageId: 'msg_demo_a1',
        toolUseId: 'tu_demo_edit_1',
        filePath: `${wsMainRoot}/src/lib/chat-engine.ts`,
        diffText: `--- a/src/lib/chat-engine.ts\n+++ b/src/lib/chat-engine.ts\n@@ -1,2 +1,2 @@\n-export const MAX_TOOL_ROUNDS = 5;\n+export const MAX_TOOL_ROUNDS = 25;`,
        existedBefore: true,
        reverted: false,
        createdAt: ts - 45 * 60_000,
        previousContent: `export const MAX_TOOL_ROUNDS = 5;\nexport async function* runChatTurn() {\n  // Autonomous multi-round tool & subagent loop\n}\n`,
      },
      {
        id: 'cp_demo_2',
        conversationId: conv1Id,
        messageId: 'msg_demo_a1',
        toolUseId: 'tu_demo_edit_2',
        filePath: `${wsMainRoot}/AGENTS.md`,
        diffText: `--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -2,2 +2,3 @@\n - 严格 TypeScript：禁止裸 any，公共函数补充 JSDoc。\n+- 所有写文件和 Shell 命令必须遵守工作区审批策略。`,
        existedBefore: true,
        reverted: false,
        createdAt: ts - 20 * 60_000,
        previousContent: `# Claw 2.0 Engineering Rules\n\n- 严格 TypeScript：禁止裸 any，公共函数补充 JSDoc。\n- 提交前必须通过 pnpm typecheck && pnpm lint && pnpm test:run。\n`,
      },
    ],
    virtualFiles,
  };
}

function getState(): BrowserDemoState {
  if (cachedState) return cachedState;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        cachedState = JSON.parse(raw) as BrowserDemoState;
        return cachedState;
      }
    } catch {
      // ignore corrupted demo storage
    }
  }
  cachedState = createSeedState();
  persistState();
  return cachedState;
}

function persistState(): void {
  if (!cachedState || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cachedState));
  } catch {
    // ignore storage quota errors
  }
}

/** 重置浏览器演示数据（供测试或演示重置使用）。 */
export function resetBrowserDemoState(): void {
  cachedState = createSeedState();
  persistState();
}

/** 将浏览器原生目录/文件选择器读到的真实本地文件注册进工作区虚拟文件系统。 */
export function registerBrowserWorkspaceFiles(
  rootPath: string,
  files: ReadonlyArray<{ relativePath: string; content: string }>,
): void {
  const state = getState();
  const prefix = rootPath.replace(/\/+$/, '');
  const ts = now();
  for (const file of files) {
    const cleanRel = file.relativePath.replace(/^\/+/, '');
    if (!cleanRel) continue;
    const fullPath = `${prefix}/${cleanRel}`;
    state.virtualFiles[fullPath] = {
      path: fullPath,
      content: file.content,
      updatedAt: ts,
    };
  }
  persistState();
}

/** 读取浏览器模式下已保存的自定义 Provider 配置（供直连兼容中转站使用）。 */
export function getBrowserCustomProvider(id: string): CustomProvider | null {
  return getState().customProviders.find((item) => item.id === id) ?? null;
}

/** 读取浏览器模式下已保存的 Provider API Key（供直连兼容中转站使用）。 */
export function getBrowserApiKey(provider: string): string | null {
  const key = getState().apiKeys[provider];
  return typeof key === 'string' && key.trim() ? key.trim() : null;
}

function browserHasEmptyPath(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return parsed.pathname.replace(/^\/+|\/+$/g, '').length === 0;
  } catch {
    return false;
  }
}

function browserModelsEndpoints(baseUrl: string): string[] {
  const base = baseUrl.trim().replace(/\/+$/, '');
  const lower = base.toLowerCase();
  if (lower.endsWith('/models')) return [base];
  if (lower.endsWith('/chat/completions')) {
    return [`${base.slice(0, -'/chat/completions'.length)}/models`];
  }
  if (lower.endsWith('/messages')) {
    return [`${base.slice(0, -'/messages'.length)}/models`];
  }
  if (browserHasEmptyPath(base)) {
    return [`${base}/v1/models`, `${base}/models`];
  }
  return [`${base}/models`];
}

function browserChatEndpoint(protocol: string, baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  const lower = base.toLowerCase();
  if (protocol === 'anthropic-compatible') {
    if (lower.endsWith('/messages')) return base;
    if (lower.endsWith('/models')) return `${base.slice(0, -'/models'.length)}/messages`;
    if (lower.endsWith('/v1')) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (lower.endsWith('/chat/completions')) return base;
  if (lower.endsWith('/models')) return `${base.slice(0, -'/models'.length)}/chat/completions`;
  if (browserHasEmptyPath(base)) return `${base}/v1/chat/completions`;
  return `${base}/chat/completions`;
}

function parseBrowserModelIds(value: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushId = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  };
  const collect = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === 'string') {
        pushId(item);
      } else if (item && typeof item === 'object' && 'id' in item) {
        pushId((item as { id?: unknown }).id);
      }
    }
  };
  if (value && typeof value === 'object') {
    const obj = value as { data?: unknown; models?: unknown };
    collect(obj.data);
    collect(obj.models);
  }
  collect(value);
  return out;
}

function maskKey(key: string): string {
  if (key.length < 4) return 'sk-…';
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

function buildFileTree(rootPath: string, files: Record<string, VirtualFile>): FileTreeNode[] {
  const prefix = rootPath.replace(/\/+$/, '');
  const rootChildren: FileTreeNode[] = [];

  for (const vf of Object.values(files)) {
    if (!vf.path.startsWith(`${prefix}/`)) continue;
    const rel = vf.path.slice(prefix.length + 1);
    const parts = rel.split('/');
    let currentList = rootChildren;
    let accPath = prefix;

    for (let i = 0; i < parts.length; i += 1) {
      const segment = parts[i]!;
      accPath = `${accPath}/${segment}`;
      const isLast = i === parts.length - 1;
      let node = currentList.find((item) => item.name === segment);
      if (!node) {
        node = {
          name: segment,
          path: accPath,
          relativePath: parts.slice(0, i + 1).join('/'),
          isDir: !isLast,
          size: isLast ? vf.content.length : 0,
          ...(isLast ? {} : { children: [] }),
        };
        currentList.push(node);
      }
      if (!isLast) {
        node.children ??= [];
        currentList = node.children;
      }
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] =>
    nodes
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((n) => (n.children ? { ...n, children: sortNodes(n.children) } : n));

  return sortNodes(rootChildren);
}

const ALL_TIME_DEMO_DAYS = 60;

function computeDemoAnalytics(days?: number | null): UsageAnalytics {
  const requestedDays =
    typeof days === 'number' && Number.isFinite(days) ? Math.floor(days) : ALL_TIME_DEMO_DAYS;
  const count = Math.max(1, Math.min(requestedDays, 365));
  const today = new Date();
  const byDay = Array.from({ length: count }, (_, idx) => {
    const offsetFromToday = count - 1 - idx;
    const d = new Date(today.getTime() - offsetFromToday * 24 * 60 * 60 * 1000);
    const date = d.toISOString().slice(0, 10);
    const wave = 1 + ((offsetFromToday * 37) % 5) * 0.22;
    const inputTokens = Math.round(28_000 * wave);
    const outputTokens = Math.round(9_400 * wave);
    const requests = Math.round(14 * wave);
    return { date, inputTokens, outputTokens, requests };
  });

  const totalInputTokens = byDay.reduce((sum, item) => sum + item.inputTokens, 0);
  const totalOutputTokens = byDay.reduce((sum, item) => sum + item.outputTokens, 0);
  const totalRequests = byDay.reduce((sum, item) => sum + item.requests, 0);
  const totalCacheReadTokens = Math.round(totalInputTokens * 0.32);
  const totalReasoningTokens = Math.round(totalOutputTokens * 0.28);

  const byModel = [
    {
      model: 'claude-sonnet-4-6',
      inputTokens: Math.round(totalInputTokens * 0.48),
      outputTokens: Math.round(totalOutputTokens * 0.45),
      cacheReadTokens: Math.round(totalCacheReadTokens * 0.65),
      requests: Math.round(totalRequests * 0.46),
    },
    {
      model: 'gpt-5',
      inputTokens: Math.round(totalInputTokens * 0.27),
      outputTokens: Math.round(totalOutputTokens * 0.30),
      cacheReadTokens: Math.round(totalCacheReadTokens * 0.20),
      requests: Math.round(totalRequests * 0.26),
    },
    {
      model: 'MiniMax-M2.7',
      inputTokens: Math.round(totalInputTokens * 0.16),
      outputTokens: Math.round(totalOutputTokens * 0.16),
      cacheReadTokens: Math.round(totalCacheReadTokens * 0.15),
      requests: Math.round(totalRequests * 0.18),
    },
    {
      model: 'deepseek-reasoner',
      inputTokens: Math.round(totalInputTokens * 0.09),
      outputTokens: Math.round(totalOutputTokens * 0.09),
      cacheReadTokens: 0,
      requests: Math.max(1, totalRequests - Math.round(totalRequests * 0.90)),
    },
  ];

  return {
    totalInputTokens,
    totalOutputTokens,
    totalReasoningTokens,
    totalCacheReadTokens,
    totalRequests,
    byDay,
    byModel,
  };
}

const DEMO_MCP_CATALOG: McpCatalogEntry[] = [
  {
    id: 'cat_filesystem',
    name: 'Filesystem',
    description: '安全读写指定目录的本地文件与目录树',
    category: 'Local Files',
    transport: 'local-command',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '/path/to/workspace'],
    envHints: [],
  },
  {
    id: 'cat_github',
    name: 'GitHub',
    description: '检索仓库、PR、Issue 与代码提交历史',
    category: 'Developer Tools',
    transport: 'local-command',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    envHints: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
  },
  {
    id: 'cat_postgres',
    name: 'PostgreSQL',
    description: '只读查询 PostgreSQL 表结构与数据分析 SQL',
    category: 'Databases',
    transport: 'local-command',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres'],
    envHints: ['DATABASE_URL'],
  },
  {
    id: 'cat_fetch',
    name: 'Web Fetch',
    description: '抓取网页正文并转换为结构化 Markdown',
    category: 'Web',
    transport: 'local-command',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    envHints: [],
  },
  {
    id: 'cat_context7',
    name: 'Context7 Docs',
    description: '通过 Streamable HTTP 实时查询主流框架官方文档',
    category: 'Documentation',
    transport: 'streamable-http',
    url: 'https://mcp.context7.com/mcp',
    envHints: ['CONTEXT7_API_KEY'],
  },
  {
    id: 'cat_linear',
    name: 'Linear (SSE)',
    description: '通过 SSE 远程连接 Linear 项目任务与周期看板',
    category: 'Productivity',
    transport: 'sse',
    url: 'https://mcp.linear.app/sse',
    envHints: ['LINEAR_API_KEY'],
  },
];

function buildSimpleDiff(filePath: string, before: string, after: string): string {
  const beforeLines = before.split('\n').slice(0, 12);
  const afterLines = after.split('\n').slice(0, 12);
  const lines = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const line of beforeLines) {
    if (!afterLines.includes(line)) lines.push(`-${line}`);
  }
  for (const line of afterLines) {
    if (!beforeLines.includes(line)) lines.push(`+${line}`);
  }
  return lines.join('\n');
}

function toPublicCheckpoint(cp: StoredCheckpoint): FileCheckpoint {
  return {
    id: cp.id,
    conversationId: cp.conversationId,
    messageId: cp.messageId,
    toolUseId: cp.toolUseId,
    filePath: cp.filePath,
    diffText: cp.diffText,
    existedBefore: cp.existedBefore,
    reverted: cp.reverted,
    createdAt: cp.createdAt,
  };
}

/** 浏览器模式模拟所有 Tauri IPC 命令 */
export async function handleBrowserFallbackInvoke<T>(
  command: string,
  args: Record<string, unknown> = {},
  emitEvent?: EventEmitter,
): Promise<T> {
  const state = getState();

  switch (command) {
    // ── Keyring / API Keys ──────────────────────────────────────────────────
    case 'get_api_key_status': {
      const provider = String(args.provider ?? '');
      const key = state.apiKeys[provider];
      return {
        configured: Boolean(key),
        preview: key ? maskKey(key) : null,
        metadataKnown: true,
      } as T;
    }
    case 'list_api_key_statuses': {
      const out: Record<string, { configured: boolean; preview: string | null; metadataKnown: boolean }> = {};
      for (const provider of ['anthropic', 'deepseek', 'openai', 'minimaxi']) {
        const key = state.apiKeys[provider];
        out[provider] = {
          configured: Boolean(key),
          preview: key ? maskKey(key) : null,
          metadataKnown: true,
        };
      }
      return out as T;
    }
    case 'sync_api_key_status': {
      const provider = String(args.provider ?? '');
      const key = state.apiKeys[provider];
      return {
        configured: Boolean(key),
        preview: key ? maskKey(key) : null,
        metadataKnown: true,
      } as T;
    }
    case 'set_api_key': {
      const provider = String(args.provider ?? '');
      const apiKey = String(args.apiKey ?? '');
      state.apiKeys[provider] = apiKey;
      persistState();
      return undefined as T;
    }
    case 'delete_api_key': {
      const provider = String(args.provider ?? '');
      delete state.apiKeys[provider];
      persistState();
      return undefined as T;
    }
    case 'get_api_key': {
      const provider = String(args.provider ?? '');
      const key = state.apiKeys[provider];
      if (!key) throw new Error(`未配置 ${provider} API Key`);
      return key as T;
    }
    case 'list_configured_providers': {
      return Object.keys(state.apiKeys).filter((k) => Boolean(state.apiKeys[k])) as T;
    }
    case 'list_provider_models': {
      return [] as T;
    }
    case 'list_custom_provider_models': {
      const input = (args.input ?? {}) as {
        protocol?: string;
        baseUrl?: string;
        apiKey?: string;
      };
      const baseUrl = String(input.baseUrl ?? '').trim();
      const apiKey = String(input.apiKey ?? '').trim();
      if (!baseUrl || !apiKey || apiKey === BROWSER_DEMO_API_KEY || typeof fetch !== 'function') {
        return [] as T;
      }
      const urls = browserModelsEndpoints(baseUrl);
      let lastErr = '代理未返回可用模型';
      for (const url of urls) {
        try {
          const resp = await fetch(url, {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'x-api-key': apiKey,
              Accept: 'application/json',
            },
          });
          if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            lastErr = `HTTP ${resp.status} (${url}): ${text.slice(0, 200)}`;
            continue;
          }
          const json: unknown = await resp.json();
          const ids = parseBrowserModelIds(json);
          if (ids.length > 0) return ids as T;
          lastErr = `未获取到可用模型: ${url}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      throw new Error(`自定义模型获取失败：${lastErr}`);
    }

    // ── Conversations & Messages ────────────────────────────────────────────
    case 'list_conversations': {
      return [...state.conversations].sort((a, b) => b.updated_at - a.updated_at) as T;
    }
    case 'get_conversation': {
      const id = String(args.id ?? '');
      const found = state.conversations.find((c) => c.id === id);
      if (!found) throw new Error(`会话不存在: ${id}`);
      return { ...found } as T;
    }
    case 'create_conversation': {
      const input = args.input as NewConversationInput;
      const ts = now();
      const conv: Conversation = {
        id: `conv_${uuid()}`,
        title: input.title,
        model: input.model,
        system_prompt: input.system_prompt ?? null,
        thinking_enabled: input.thinking_enabled ? 1 : 0,
        thinking_budget: input.thinking_budget ?? null,
        workspace_id: input.workspace_id ?? null,
        agent_profile_id: input.agent_profile_id ?? null,
        approval_mode: input.approval_mode ?? 'ask',
        pinned: input.pinned ? 1 : 0,
        tags: input.tags ?? null,
        created_at: ts,
        updated_at: ts,
      };
      state.conversations.unshift(conv);
      persistState();
      return { ...conv } as T;
    }
    case 'update_conversation': {
      const input = args.input as UpdateConversationInput;
      const idx = state.conversations.findIndex((c) => c.id === input.id);
      if (idx === -1) throw new Error(`会话不存在: ${input.id}`);
      const prev = state.conversations[idx]!;
      state.conversations[idx] = {
        ...prev,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.system_prompt !== undefined ? { system_prompt: input.system_prompt } : {}),
        ...(input.thinking_enabled !== undefined
          ? { thinking_enabled: input.thinking_enabled ? 1 : 0 }
          : {}),
        ...(input.thinking_budget !== undefined ? { thinking_budget: input.thinking_budget } : {}),
        ...(input.workspace_id !== undefined ? { workspace_id: input.workspace_id } : {}),
        ...(input.agent_profile_id !== undefined
          ? { agent_profile_id: input.agent_profile_id }
          : {}),
        ...(input.approval_mode !== undefined ? { approval_mode: input.approval_mode } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned ? 1 : 0 } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        updated_at: now(),
      };
      persistState();
      return undefined as T;
    }
    case 'delete_conversation': {
      const id = String(args.id ?? '');
      state.conversations = state.conversations.filter((c) => c.id !== id);
      state.messages = state.messages.filter((m) => m.conversation_id !== id);
      persistState();
      return undefined as T;
    }
    case 'delete_conversations': {
      const ids = new Set((args.ids as string[]) ?? []);
      state.conversations = state.conversations.filter((c) => !ids.has(c.id));
      state.messages = state.messages.filter((m) => !ids.has(m.conversation_id));
      persistState();
      return undefined as T;
    }
    case 'list_messages': {
      const conversationId = String(args.conversationId ?? '');
      return state.messages
        .filter((m) => m.conversation_id === conversationId)
        .sort((a, b) => a.created_at - b.created_at) as T;
    }
    case 'save_message': {
      const input = args.input as NewMessageInput;
      const msg: Message = {
        id: input.id,
        conversation_id: input.conversation_id,
        parent_id: input.parent_id ?? null,
        role: input.role,
        content: input.content,
        thinking: input.thinking ?? null,
        tool_calls: input.tool_calls ?? null,
        tool_results: input.tool_results ?? null,
        attachments: input.attachments ?? null,
        model: input.model ?? null,
        usage: input.usage ?? null,
        created_at: now(),
      };
      const existingIdx = state.messages.findIndex((m) => m.id === msg.id);
      if (existingIdx >= 0) {
        state.messages[existingIdx] = msg;
      } else {
        state.messages.push(msg);
      }
      const conv = state.conversations.find((c) => c.id === msg.conversation_id);
      if (conv) conv.updated_at = msg.created_at;
      persistState();
      return msg as T;
    }
    case 'delete_message': {
      const id = String(args.id ?? '');
      state.messages = state.messages.filter((m) => m.id !== id);
      persistState();
      return undefined as T;
    }
    case 'search_messages': {
      const query = String(args.query ?? '').trim().toLowerCase();
      const limit = Number(args.limit ?? 30);
      if (!query) return [] as T;
      const convTitleMap = new Map(state.conversations.map((c) => [c.id, c.title]));
      const hits: MessageSearchHit[] = [];
      for (const m of state.messages) {
        if (m.content.toLowerCase().includes(query)) {
          let plainText = m.content;
          try {
            const parsed = JSON.parse(m.content) as Array<{ type?: string; text?: string }>;
            plainText = parsed
              .filter((b) => b.type === 'text' && typeof b.text === 'string')
              .map((b) => b.text)
              .join(' ');
          } catch {
            // keep raw content
          }
          const idx = plainText.toLowerCase().indexOf(query);
          const start = Math.max(0, idx - 32);
          const snippet = plainText.slice(start, start + 140) || plainText.slice(0, 140);
          hits.push({
            messageId: m.id,
            conversationId: m.conversation_id,
            conversationTitle: convTitleMap.get(m.conversation_id) ?? '未命名会话',
            role: m.role,
            snippet,
            createdAt: m.created_at,
          });
          if (hits.length >= limit) break;
        }
      }
      return hits as T;
    }
    case 'get_usage_analytics': {
      const rawDays = args.days;
      const days =
        typeof rawDays === 'number' && Number.isFinite(rawDays) ? rawDays : null;
      return computeDemoAnalytics(days) as T;
    }

    // ── Prompts ─────────────────────────────────────────────────────────────
    case 'list_prompt_presets':
      return [...state.prompts] as T;
    case 'create_prompt_preset': {
      const input = args.input as { name: string; content: string; builtin?: boolean };
      const created: PromptPreset = {
        id: `preset_${uuid()}`,
        name: input.name,
        content: input.content,
        builtin: input.builtin ? 1 : 0,
        created_at: now(),
      };
      state.prompts.unshift(created);
      persistState();
      return created as T;
    }
    case 'update_prompt_preset': {
      const input = args.input as { id: string; name?: string; content?: string };
      state.prompts = state.prompts.map((p) =>
        p.id === input.id
          ? { ...p, name: input.name ?? p.name, content: input.content ?? p.content }
          : p,
      );
      persistState();
      return undefined as T;
    }
    case 'delete_prompt_preset': {
      const id = String(args.id ?? '');
      state.prompts = state.prompts.filter((p) => p.id !== id);
      persistState();
      return undefined as T;
    }

    // ── Custom Providers ────────────────────────────────────────────────────
    case 'list_custom_providers':
      return [...state.customProviders] as T;
    case 'create_custom_provider': {
      const input = args.input as CustomProviderInput & { id?: CustomProvider['id'] };
      const ts = now();
      const created: CustomProvider = {
        id: input.id ?? (`custom:${uuid()}` as CustomProvider['id']),
        name: input.name,
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        modelIds: input.modelIds,
        selectedModelId: input.selectedModelId,
        enabled: true,
        supportsThinking: input.supportsThinking,
        supportsTools: input.supportsTools,
        streamMode: input.streamMode,
        createdAt: ts,
        updatedAt: ts,
      };
      state.customProviders.push(created);
      persistState();
      return created as T;
    }
    case 'update_custom_provider': {
      const id = String(args.id ?? '');
      const patch = (args.patch ?? {}) as CustomProviderPatch;
      const idx = state.customProviders.findIndex((p) => p.id === id);
      if (idx === -1) throw new Error('自定义 Provider 不存在');
      const updated: CustomProvider = {
        ...state.customProviders[idx]!,
        ...patch,
        updatedAt: now(),
      };
      state.customProviders[idx] = updated;
      persistState();
      return updated as T;
    }
    case 'delete_custom_provider': {
      const id = String(args.id ?? '');
      state.customProviders = state.customProviders.filter((p) => p.id !== id);
      persistState();
      return undefined as T;
    }
    case 'test_custom_provider_chat': {
      const input = args.input as {
        protocol: string;
        baseUrl: string;
        streamMode: string;
        apiKey?: string;
        model?: string;
      };
      const apiKey = String(input.apiKey ?? '').trim();
      const model = String(input.model ?? '').trim();
      if (!apiKey || apiKey === BROWSER_DEMO_API_KEY || !model || typeof fetch !== 'function') {
        return {
          endpoint: input.baseUrl,
          protocol: input.protocol,
          streamMode: input.streamMode,
          hasText: true,
          hasThinking: false,
          preview: 'OK (Browser Demo)',
        } as T;
      }

      const probeWithProtocol = async (protocol: string) => {
        const endpoint = browserChatEndpoint(protocol, input.baseUrl);
        const isAnthropic = protocol === 'anthropic-compatible';
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(isAnthropic
            ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
            : { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey }),
        };
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: 'Reply exactly: OK' }],
            max_tokens: 32,
            stream: false,
          }),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw new Error(
            `Custom provider chat HTTP ${resp.status} (${endpoint}): ${text.slice(0, 240)}`,
          );
        }
        const data = (await resp.json()) as Record<string, unknown>;
        let textPreview = '';
        let thinkingPreview = '';
        if (Array.isArray(data.choices) && data.choices[0] && typeof data.choices[0] === 'object') {
          const msg = (data.choices[0] as { message?: Record<string, unknown> }).message ?? {};
          if (typeof msg.content === 'string') textPreview = msg.content.trim();
          const reason = msg.reasoning_content ?? msg.reasoning ?? msg.thinking;
          if (typeof reason === 'string') thinkingPreview = reason.trim();
        } else if (Array.isArray(data.content)) {
          for (const block of data.content as Array<Record<string, unknown>>) {
            if (block.type === 'text' && typeof block.text === 'string' && !textPreview) {
              textPreview = block.text.trim();
            }
            if (block.type === 'thinking' && typeof block.thinking === 'string' && !thinkingPreview) {
              thinkingPreview = block.thinking.trim();
            }
          }
        }
        if (!textPreview && !thinkingPreview) {
          throw new Error(`接口返回成功但未包含文本或推理输出 (${endpoint})`);
        }
        return {
          endpoint,
          protocol,
          streamMode: input.streamMode,
          hasText: Boolean(textPreview),
          hasThinking: Boolean(thinkingPreview),
          preview: (textPreview || thinkingPreview).slice(0, 120),
        };
      };

      try {
        return (await probeWithProtocol(input.protocol)) as T;
      } catch (primaryErr) {
        if (input.streamMode !== 'auto') throw primaryErr;
        const altProtocol =
          input.protocol === 'anthropic-compatible'
            ? 'openai-compatible'
            : 'anthropic-compatible';
        try {
          return (await probeWithProtocol(altProtocol)) as T;
        } catch {
          throw primaryErr;
        }
      }
    }

    // ── MCP 2025 ────────────────────────────────────────────────────────────
    case 'list_mcp_servers':
      return [...state.mcpServers] as T;
    case 'create_mcp_server': {
      const input = args.input as McpServerInput;
      const ts = now();
      const id = `mcp_${uuid().slice(0, 8)}`;
      const created: McpServer = {
        id,
        name: input.name,
        transport: input.transport,
        command: input.command,
        args: input.args,
        workingDirectory: input.workingDirectory,
        envKeys: Object.keys(input.env ?? {}),
        url: input.url,
        headerKeys: Object.keys(input.headers ?? {}),
        timeoutSecs: input.timeoutSecs ?? 60,
        enabled: input.enabled,
        status: {
          serverId: id,
          phase: 'not_tested',
          supportsTools: false,
          toolCount: 0,
        },
        tools: [],
        createdAt: ts,
        updatedAt: ts,
      };
      state.mcpServers.push(created);
      persistState();
      return created as T;
    }
    case 'update_mcp_server': {
      const input = args.input as McpServerUpdateInput;
      const idx = state.mcpServers.findIndex((s) => s.id === input.id);
      if (idx === -1) throw new Error(`MCP Server 不存在: ${input.id}`);
      const prev = state.mcpServers[idx]!;
      const updated: McpServer = {
        ...prev,
        name: input.name,
        transport: input.transport,
        command: input.command,
        args: input.args,
        workingDirectory: input.workingDirectory,
        envKeys: Object.keys(input.env ?? {}),
        url: input.url,
        headerKeys: Object.keys(input.headers ?? {}),
        timeoutSecs: input.timeoutSecs ?? prev.timeoutSecs,
        enabled: input.enabled,
        updatedAt: now(),
      };
      state.mcpServers[idx] = updated;
      persistState();
      return updated as T;
    }
    case 'test_mcp_server':
    case 'refresh_mcp_server_tools': {
      const id = String(args.id ?? '');
      const server = state.mcpServers.find((s) => s.id === id);
      if (!server) throw new Error(`MCP Server 不存在: ${id}`);
      const status: McpServerStatus = {
        serverId: server.id,
        phase: 'ready',
        serverName: server.name,
        serverVersion: '2025.03-demo',
        supportsTools: true,
        toolCount: server.tools.length,
        lastCheckedAt: now(),
      };
      server.status = status;
      persistState();
      return status as T;
    }
    case 'list_mcp_tools': {
      const serverId = args.serverId ? String(args.serverId) : null;
      const tools: McpTool[] = [];
      for (const s of state.mcpServers) {
        if (!s.enabled) continue;
        if (serverId && s.id !== serverId) continue;
        tools.push(...s.tools.filter((t) => t.enabled));
      }
      return tools as T;
    }
    case 'call_mcp_tool': {
      const input = args.input as McpToolCallInput;
      const res: McpToolCallResult = {
        toolUseId: input.toolUseId,
        content: JSON.stringify(
          {
            demo: true,
            tool: input.runtimeName,
            arguments: input.arguments,
            message: 'Browser demo fallback simulated MCP tool execution.',
          },
          null,
          2,
        ),
        isError: false,
        summary: 'Simulated MCP execution',
      };
      return res as T;
    }
    case 'delete_mcp_server': {
      const id = String(args.id ?? '');
      state.mcpServers = state.mcpServers.filter((s) => s.id !== id);
      persistState();
      return undefined as T;
    }
    case 'set_mcp_server_enabled': {
      const id = String(args.id ?? '');
      const enabled = Boolean(args.enabled);
      const server = state.mcpServers.find((s) => s.id === id);
      if (!server) throw new Error(`MCP Server 不存在: ${id}`);
      server.enabled = enabled;
      server.tools = server.tools.map((t) => ({ ...t, enabled }));
      server.updatedAt = now();
      persistState();
      return { ...server } as T;
    }
    case 'list_mcp_resources': {
      const serverId = String(args.serverId ?? '');
      const server = state.mcpServers.find((s) => s.id === serverId);
      const resources: McpResource[] = server
        ? [
            {
              serverId: server.id,
              serverName: server.name,
              uri: `claw://demo/${server.id}/overview.md`,
              name: `${server.name} Overview`,
              description: '示例 MCP 资源文档',
              mimeType: 'text/markdown',
            },
          ]
        : [];
      return resources as T;
    }
    case 'read_mcp_resource': {
      const uri = String(args.uri ?? '');
      const content: McpResourceContent = {
        uri,
        mimeType: 'text/markdown',
        text: `# MCP Resource: ${uri}\n\n这是浏览器预览模式下的示例 MCP 资源正文。`,
      };
      return content as T;
    }
    case 'list_mcp_prompts': {
      const serverId = String(args.serverId ?? '');
      const server = state.mcpServers.find((s) => s.id === serverId);
      const prompts: McpPrompt[] = server
        ? [
            {
              serverId: server.id,
              serverName: server.name,
              name: 'summarize_context',
              description: '基于当前 MCP 数据源生成结构化摘要',
              arguments: [{ name: 'topic', description: '关注主题', required: true }],
            },
          ]
        : [];
      return prompts as T;
    }
    case 'get_mcp_prompt': {
      const name = String(args.name ?? '');
      const promptArgs = (args.arguments ?? {}) as Record<string, string>;
      return `执行 MCP 提示模板 ${name}，参数：${JSON.stringify(promptArgs)}` as T;
    }
    case 'get_mcp_catalog':
      return DEMO_MCP_CATALOG as T;

    // ── Local Tools & Checkpoints ───────────────────────────────────────────
    case 'read_text_file': {
      const path = String(args.path ?? '');
      const vf = state.virtualFiles[path];
      if (!vf) {
        throw new Error(`文件不存在（浏览器演示环境）: ${path}`);
      }
      return { path: vf.path, content: vf.content, size: vf.content.length } as T;
    }
    case 'list_dir': {
      const path = String(args.path ?? '').replace(/\/+$/, '');
      const tree = buildFileTree(path, state.virtualFiles);
      return {
        path,
        entries: tree.map((n) => ({
          name: n.name,
          path: n.path,
          is_dir: n.isDir,
          size: n.size,
        })),
      } as T;
    }
    case 'write_text_file': {
      const path = String(args.path ?? '');
      const content = String(args.content ?? '');
      const existing = state.virtualFiles[path];
      let checkpointId: string | undefined;
      let diff: string | undefined;
      if (existing) {
        diff = buildSimpleDiff(path, existing.content, content);
        checkpointId = `cp_${uuid().slice(0, 8)}`;
        state.checkpoints.unshift({
          id: checkpointId,
          conversationId:
            typeof args.conversationId === 'string' && args.conversationId
              ? args.conversationId
              : (state.conversations[0]?.id ?? 'default'),
          messageId: typeof args.messageId === 'string' ? args.messageId : null,
          toolUseId: typeof args.toolUseId === 'string' ? args.toolUseId : null,
          filePath: path,
          diffText: diff,
          existedBefore: true,
          reverted: false,
          createdAt: now(),
          previousContent: existing.content,
        });
      }
      state.virtualFiles[path] = { path, content, updatedAt: now() };
      persistState();
      return {
        path,
        bytes_written: content.length,
        ...(checkpointId ? { checkpoint_id: checkpointId, diff } : {}),
      } as T;
    }
    case 'edit_file_patch': {
      const input = args.input as EditFilePatchInput;
      const existing = state.virtualFiles[input.path];
      const before = existing?.content ?? '';
      if (existing && input.target && !before.includes(input.target)) {
        throw new Error(`未在 ${input.path} 中找到匹配目标文本`);
      }
      const after = !input.target
        ? input.replacement
        : input.replaceAll
          ? before.split(input.target).join(input.replacement)
          : before.replace(input.target, input.replacement);
      const replacements = !input.target
        ? 1
        : input.replaceAll
          ? Math.max(1, before.split(input.target).length - 1)
          : 1;
      const diff = buildSimpleDiff(input.path, before, after);
      const checkpointId = `cp_${uuid().slice(0, 8)}`;
      state.virtualFiles[input.path] = { path: input.path, content: after, updatedAt: now() };
      state.checkpoints.unshift({
        id: checkpointId,
        conversationId: input.conversationId ?? state.conversations[0]?.id ?? 'default',
        messageId: input.messageId ?? null,
        toolUseId: input.toolUseId ?? null,
        filePath: input.path,
        diffText: diff,
        existedBefore: Boolean(existing),
        reverted: false,
        createdAt: now(),
        previousContent: existing ? before : null,
      });
      persistState();
      const result: EditFilePatchResult = {
        path: input.path,
        checkpointId,
        diff,
        replacements,
        bytesWritten: after.length,
      };
      return result as T;
    }
    case 'revert_file_checkpoint': {
      const checkpointId = String(args.checkpointId ?? '');
      const cp = state.checkpoints.find((item) => item.id === checkpointId);
      if (!cp) throw new Error(`Checkpoint 不存在: ${checkpointId}`);
      let deletedNewFile = false;
      if (cp.existedBefore && cp.previousContent !== null) {
        state.virtualFiles[cp.filePath] = {
          path: cp.filePath,
          content: cp.previousContent,
          updatedAt: now(),
        };
      } else {
        delete state.virtualFiles[cp.filePath];
        deletedNewFile = true;
      }
      cp.reverted = true;
      persistState();
      const result: RevertCheckpointResult = {
        checkpointId: cp.id,
        path: cp.filePath,
        restored: true,
        deletedNewFile,
      };
      return result as T;
    }
    case 'list_file_checkpoints': {
      const conversationId = String(args.conversationId ?? '');
      return state.checkpoints
        .filter((cp) => cp.conversationId === conversationId)
        .map(toPublicCheckpoint) as T;
    }
    case 'grep_search': {
      const input = args.input as GrepSearchInput;
      const flags = input.caseSensitive ? 'g' : 'gi';
      const maxResults = input.maxResults ?? 50;
      let regex: RegExp;
      try {
        regex = new RegExp(input.pattern, flags);
      } catch {
        regex = new RegExp(input.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
      }
      const matches: GrepSearchResult['matches'] = [];
      for (const vf of Object.values(state.virtualFiles)) {
        if (input.rootPath && !vf.path.startsWith(input.rootPath.replace(/\/+$/, ''))) continue;
        const lines = vf.content.split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          regex.lastIndex = 0;
          if (regex.test(lines[i]!)) {
            matches.push({ path: vf.path, lineNumber: i + 1, lineText: lines[i]! });
            if (matches.length >= maxResults) {
              return { rootPath: input.rootPath, matches, truncated: true } as T;
            }
          }
        }
      }
      return { rootPath: input.rootPath, matches, truncated: false } as T;
    }
    case 'find_files': {
      const input = args.input as FindFilesInput;
      const needle = input.pattern.replace(/\*/g, '').toLowerCase();
      const prefix = input.rootPath.replace(/\/+$/, '');
      const files: FindFilesResult['files'] = [];
      for (const vf of Object.values(state.virtualFiles)) {
        if (!vf.path.startsWith(prefix)) continue;
        const rel = vf.path.slice(prefix.length).replace(/^\/+/, '');
        if (!needle || rel.toLowerCase().includes(needle)) {
          files.push({
            path: vf.path,
            relativePath: rel,
            isDir: false,
            size: vf.content.length,
          });
        }
      }
      return {
        rootPath: input.rootPath,
        files: files.slice(0, input.maxResults ?? 100),
        truncated: files.length > (input.maxResults ?? 100),
      } as T;
    }
    case 'read_file_tree': {
      const rootPath = String(args.rootPath ?? '');
      return buildFileTree(rootPath, state.virtualFiles) as T;
    }
    case 'get_git_status': {
      const result: GitStatusResult = {
        isRepo: true,
        branch: 'main',
        dirtyCount: 2,
        entries: [
          { path: 'src/lib/chat-engine.ts', status: 'M' },
          { path: 'src/stores/workstation.ts', status: 'A' },
        ],
      };
      return result as T;
    }
    case 'get_git_diff': {
      return `diff --git a/src/lib/chat-engine.ts b/src/lib/chat-engine.ts\n--- a/src/lib/chat-engine.ts\n+++ b/src/lib/chat-engine.ts\n@@ -1 +1 @@\n-export const MAX_TOOL_ROUNDS = 5;\n+export const MAX_TOOL_ROUNDS = 25;` as T;
    }
    case 'extract_attachment_text': {
      const path = String(args.path ?? '');
      const vf = state.virtualFiles[path];
      const name = path.split('/').pop() ?? path;
      const extracted: ExtractedAttachment = {
        name,
        path,
        mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain',
        sizeBytes: vf ? vf.content.length : 128,
        extractedText: vf ? vf.content : `[Browser Demo] Extracted text preview for ${name}`,
        truncated: false,
      };
      return extracted as T;
    }

    // ── Shell ───────────────────────────────────────────────────────────────
    case 'run_shell_command': {
      const input = args.input as RunShellInput;
      const cwd = input.cwd || state.workspaces[0]?.rootPath || '/Users/demo/projects/claw-client';
      const stdout = `$ ${input.command}\n[browser-demo] executed safely in ${cwd}\n✓ OK\n`;
      if (emitEvent) {
        const startEv: ShellOutputEvent = {
          runId: input.runId,
          stream: 'system',
          chunk: `Running "${input.command}" in ${cwd}\n`,
        };
        const outEv: ShellOutputEvent = {
          runId: input.runId,
          stream: 'stdout',
          chunk: stdout,
        };
        emitEvent('shell-output', startEv);
        emitEvent('shell-output', outEv);
      }
      const res: ShellExecResult = {
        runId: input.runId,
        command: input.command,
        cwd,
        exitCode: 0,
        stdout,
        stderr: '',
        durationMs: 42,
        timedOut: false,
        cancelled: false,
      };
      return res as T;
    }
    case 'cancel_shell_command':
      return true as T;

    // ── Web & Local Models ──────────────────────────────────────────────────
    case 'web_fetch': {
      const url = String(args.url ?? '');
      const res: WebFetchResult = {
        url,
        finalUrl: url,
        status: 200,
        title: `Preview: ${url}`,
        contentMarkdown: `# Fetched Content (${url})\n\n浏览器预览模式下模拟返回结构化 Markdown 摘要。运行 Tauri 桌面端时将发起真实服务端抓取。`,
        truncated: false,
      };
      return res as T;
    }
    case 'web_search': {
      const query = String(args.query ?? '');
      const hits: WebSearchHit[] = [
        {
          title: `${query} — Official Documentation`,
          url: 'https://docs.example.com/guide',
          snippet: `关于「${query}」的权威工程实践与 API 规范摘要（浏览器演示数据）。`,
        },
        {
          title: `${query} — Architecture Patterns`,
          url: 'https://engineering.example.com/patterns',
          snippet: `对比分析「${query}」在不同生产规模下的取舍与最佳落地路径。`,
        },
      ];
      return hits.slice(0, Number(args.maxResults ?? 5)) as T;
    }
    case 'discover_local_models': {
      const discovered: LocalModelDiscovery[] = [
        {
          runtime: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          available: true,
          models: ['qwen2.5-coder:14b', 'llama3.3:latest'],
        },
        {
          runtime: 'lmstudio',
          baseUrl: 'http://127.0.0.1:1234/v1',
          available: false,
          models: [],
        },
      ];
      return discovered as T;
    }

    // ── Workspaces ──────────────────────────────────────────────────────────
    case 'list_workspaces':
      return [...state.workspaces] as T;
    case 'create_workspace': {
      const input = args.input as WorkspaceInput;
      const ts = now();
      const ws: Workspace = {
        id: `ws_${uuid().slice(0, 8)}`,
        name: input.name,
        rootPath: input.rootPath,
        defaultModel: input.defaultModel ?? null,
        approvalMode: input.approvalMode ?? 'ask',
        createdAt: ts,
        updatedAt: ts,
      };
      state.workspaces.unshift(ws);
      persistState();
      return ws as T;
    }
    case 'update_workspace': {
      const input = args.input as WorkspaceUpdateInput;
      const idx = state.workspaces.findIndex((w) => w.id === input.id);
      if (idx === -1) throw new Error(`工作区不存在: ${input.id}`);
      const updated: Workspace = {
        ...state.workspaces[idx]!,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.rootPath !== undefined ? { rootPath: input.rootPath } : {}),
        ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel } : {}),
        ...(input.approvalMode !== undefined ? { approvalMode: input.approvalMode } : {}),
        updatedAt: now(),
      };
      state.workspaces[idx] = updated;
      persistState();
      return updated as T;
    }
    case 'delete_workspace': {
      const id = String(args.id ?? '');
      state.workspaces = state.workspaces.filter((w) => w.id !== id);
      persistState();
      return undefined as T;
    }
    case 'load_workspace_context': {
      const id = String(args.id ?? '');
      const ws = state.workspaces.find((w) => w.id === id);
      if (!ws) throw new Error(`工作区不存在: ${id}`);
      const prefix = ws.rootPath.replace(/\/+$/, '');
      const ruleNames = ['AGENTS.md', 'CLAUDE.md', '.cursorrules'];
      const rulesFiles = ruleNames
        .map((name) => state.virtualFiles[`${prefix}/${name}`])
        .filter((vf): vf is VirtualFile => Boolean(vf))
        .map((vf) => ({
          name: vf.path.split('/').pop() ?? 'AGENTS.md',
          path: vf.path,
          content: vf.content,
        }));
      const ctx: WorkspaceContext = {
        workspace: ws,
        rulesFiles,
        gitStatus: {
          isRepo: true,
          branch: 'main',
          dirtyCount: 2,
          entries: [
            { path: 'src/lib/chat-engine.ts', status: 'M' },
            { path: 'src/stores/workstation.ts', status: 'A' },
          ],
        },
      };
      return ctx as T;
    }

    // ── Agent Profiles ──────────────────────────────────────────────────────
    case 'list_agent_profiles':
      return [...state.agentProfiles] as T;
    case 'upsert_agent_profile': {
      const input = args.input as AgentProfileInput;
      const ts = now();
      const idx = input.id ? state.agentProfiles.findIndex((p) => p.id === input.id) : -1;
      const profile: AgentProfile = {
        id: input.id ?? `agent_${uuid().slice(0, 8)}`,
        name: input.name,
        avatar: input.avatar || '🤖',
        description: input.description,
        model: input.model ?? null,
        thinkingBudget: input.thinkingBudget ?? null,
        systemPrompt: input.systemPrompt,
        enabledTools: [...input.enabledTools],
        mcpServerIds: [...input.mcpServerIds],
        skillNames: [...input.skillNames],
        kbIds: [...input.kbIds],
        builtin: input.builtin ?? (idx >= 0 ? state.agentProfiles[idx]!.builtin : false),
        createdAt: idx >= 0 ? state.agentProfiles[idx]!.createdAt : ts,
        updatedAt: ts,
      };
      if (idx >= 0) {
        state.agentProfiles[idx] = profile;
      } else {
        state.agentProfiles.unshift(profile);
      }
      persistState();
      return profile as T;
    }
    case 'delete_agent_profile': {
      const id = String(args.id ?? '');
      state.agentProfiles = state.agentProfiles.filter((p) => p.id !== id);
      persistState();
      return undefined as T;
    }

    // ── Skills ──────────────────────────────────────────────────────────────
    case 'list_local_skills':
      return [...state.skills] as T;
    case 'read_skill_content': {
      const path = String(args.path ?? '');
      return (state.skillBodies[path] ?? `# Skill (${path})\n`) as T;
    }
    case 'save_local_skill': {
      const name = String(args.name ?? '').trim();
      const description = String(args.description ?? '').trim();
      const body = String(args.body ?? '');
      const workspaceRoot = args.workspaceRoot ? String(args.workspaceRoot) : null;
      const path = workspaceRoot
        ? `${workspaceRoot.replace(/\/+$/, '')}/.claw/skills/${name}/SKILL.md`
        : `/Users/demo/.claw/skills/${name}/SKILL.md`;
      const summary: SkillSummary = {
        id: `skill_${name}`,
        name,
        description,
        source: workspaceRoot ? 'workspace' : 'global',
        path,
        updatedAt: now(),
      };
      state.skillBodies[path] = body;
      state.skills = [summary, ...state.skills.filter((s) => s.path !== path)];
      persistState();
      return summary as T;
    }
    case 'delete_local_skill': {
      const path = String(args.path ?? '');
      state.skills = state.skills.filter((s) => s.path !== path);
      delete state.skillBodies[path];
      persistState();
      return undefined as T;
    }

    // ── Artifacts ───────────────────────────────────────────────────────────
    case 'list_artifacts': {
      const conversationId = String(args.conversationId ?? '');
      return state.artifacts
        .filter((a) => a.conversationId === conversationId)
        .sort((a, b) => b.createdAt - a.createdAt) as T;
    }
    case 'save_artifact': {
      const input = args.input as ArtifactInput;
      const existingSame = state.artifacts.filter(
        (a) => a.conversationId === input.conversationId && a.title === input.title,
      );
      const nextVersion =
        input.version ??
        (existingSame.length > 0
          ? Math.max(...existingSame.map((a) => a.version)) + 1
          : 1);
      const item: ArtifactItem = {
        id: input.id ?? `art_${uuid().slice(0, 8)}`,
        conversationId: input.conversationId,
        messageId: input.messageId ?? null,
        title: input.title,
        kind: input.kind,
        language: input.language ?? null,
        content: input.content,
        version: nextVersion,
        createdAt: now(),
      };
      state.artifacts = [item, ...state.artifacts.filter((a) => a.id !== item.id)];
      persistState();
      return item as T;
    }
    case 'delete_artifact': {
      const id = String(args.id ?? '');
      state.artifacts = state.artifacts.filter((a) => a.id !== id);
      persistState();
      return undefined as T;
    }

    // ── Knowledge Base ──────────────────────────────────────────────────────
    case 'list_knowledge_bases':
      return [...state.knowledgeBases] as T;
    case 'create_knowledge_base': {
      const name = String(args.name ?? '');
      const description = String(args.description ?? '');
      const embeddingModel = args.embeddingModel ? String(args.embeddingModel) : null;
      const ts = now();
      const kb: KnowledgeBase = {
        id: `kb_${uuid().slice(0, 8)}`,
        name,
        description,
        embeddingModel,
        documentCount: 0,
        chunkCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      state.knowledgeBases.unshift(kb);
      persistState();
      return kb as T;
    }
    case 'delete_knowledge_base': {
      const id = String(args.id ?? '');
      state.knowledgeBases = state.knowledgeBases.filter((kb) => kb.id !== id);
      state.kbDocuments = state.kbDocuments.filter((doc) => doc.kbId !== id);
      state.kbChunks = state.kbChunks.filter((chunk) => chunk.kbId !== id);
      persistState();
      return undefined as T;
    }
    case 'list_kb_documents': {
      const kbId = String(args.kbId ?? '');
      return state.kbDocuments.filter((doc) => doc.kbId === kbId) as T;
    }
    case 'ingest_kb_paths': {
      const kbId = String(args.kbId ?? '');
      const paths = (args.paths as string[]) ?? [];
      const created: KbDocument[] = [];
      for (const p of paths) {
        const title = p.split('/').pop() ?? p;
        const vf = state.virtualFiles[p];
        const body = vf?.content ?? `已导入本地文档 ${title}（路径：${p}）`;
        const docId = `kbdoc_${uuid().slice(0, 8)}`;
        const doc: KbDocument = {
          id: docId,
          kbId,
          title,
          sourcePath: p,
          mimeType: title.endsWith('.md') ? 'text/markdown' : 'text/plain',
          chunkCount: 1,
          sizeBytes: body.length,
          createdAt: now(),
        };
        state.kbDocuments.unshift(doc);
        state.kbChunks.push({
          chunkId: `chunk_${uuid().slice(0, 8)}`,
          kbId,
          documentId: docId,
          documentTitle: title,
          sourcePath: p,
          chunkIndex: 0,
          content: body,
        });
        created.push(doc);
      }
      const kb = state.knowledgeBases.find((item) => item.id === kbId);
      if (kb) {
        kb.documentCount = state.kbDocuments.filter((d) => d.kbId === kbId).length;
        kb.chunkCount = state.kbChunks.filter((c) => c.kbId === kbId).length;
        kb.updatedAt = now();
      }
      persistState();
      return created as T;
    }
    case 'delete_kb_document': {
      const documentId = String(args.documentId ?? '');
      const doc = state.kbDocuments.find((d) => d.id === documentId);
      state.kbDocuments = state.kbDocuments.filter((d) => d.id !== documentId);
      state.kbChunks = state.kbChunks.filter((c) => c.documentId !== documentId);
      if (doc) {
        const kb = state.knowledgeBases.find((item) => item.id === doc.kbId);
        if (kb) {
          kb.documentCount = state.kbDocuments.filter((d) => d.kbId === doc.kbId).length;
          kb.chunkCount = state.kbChunks.filter((c) => c.kbId === doc.kbId).length;
        }
      }
      persistState();
      return undefined as T;
    }
    case 'search_knowledge_base': {
      const kbIds = (args.kbIds as string[]) ?? [];
      const query = String(args.query ?? '').trim().toLowerCase();
      const topK = Number(args.topK ?? 6);
      const terms = query.split(/\s+/).filter(Boolean);
      const pool =
        kbIds.length > 0
          ? state.kbChunks.filter((c) => kbIds.includes(c.kbId))
          : state.kbChunks;
      const scored: KbSearchHit[] = pool
        .map((chunk) => {
          const hay = `${chunk.documentTitle} ${chunk.content}`.toLowerCase();
          let score = 0;
          if (query && hay.includes(query)) score += 2.0;
          for (const term of terms) {
            if (hay.includes(term)) score += 1.0;
          }
          return { ...chunk, score };
        })
        .filter((item) => (terms.length === 0 ? true : item.score > 0))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
      return scored as T;
    }

    // ── Memories ────────────────────────────────────────────────────────────
    case 'list_memories': {
      const workspaceId = args.workspaceId ? String(args.workspaceId) : null;
      const filtered = !workspaceId
        ? [...state.memories]
        : state.memories.filter(
            (m) => m.scope === 'global' || m.workspaceId === workspaceId,
          );
      filtered.sort((a, b) => {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff !== 0) return pinDiff;
        return b.updatedAt - a.updatedAt;
      });
      return filtered as T;
    }
    case 'save_memory': {
      const input = args.input as MemoryInput;
      const ts = now();
      const entry: MemoryEntry = {
        id: `mem_${uuid().slice(0, 8)}`,
        scope: input.scope,
        workspaceId: input.workspaceId ?? null,
        category: input.category,
        content: input.content,
        sourceConversationId: input.sourceConversationId ?? null,
        enabled: input.enabled ?? true,
        pinned: Boolean(input.pinned),
        createdAt: ts,
        updatedAt: ts,
      };
      state.memories.unshift(entry);
      persistState();
      return entry as T;
    }
    case 'update_memory': {
      const input = args.input as MemoryUpdateInput;
      const idx = state.memories.findIndex((m) => m.id === input.id);
      if (idx === -1) throw new Error(`记忆条目不存在: ${input.id}`);
      const updated: MemoryEntry = {
        ...state.memories[idx]!,
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
        updatedAt: now(),
      };
      state.memories[idx] = updated;
      persistState();
      return updated as T;
    }
    case 'toggle_memory_pin': {
      const id = String(args.id ?? '');
      const pinned = Boolean(args.pinned);
      const idx = state.memories.findIndex((m) => m.id === id);
      if (idx === -1) throw new Error(`记忆条目不存在: ${id}`);
      const updated: MemoryEntry = {
        ...state.memories[idx]!,
        pinned,
        updatedAt: now(),
      };
      state.memories[idx] = updated;
      persistState();
      return updated as T;
    }
    case 'delete_memory': {
      const id = String(args.id ?? '');
      state.memories = state.memories.filter((m) => m.id !== id);
      persistState();
      return undefined as T;
    }

    // ── Automations ─────────────────────────────────────────────────────────
    case 'list_automations':
      return [...state.automations] as T;
    case 'upsert_automation': {
      const input = args.input as AutomationInput;
      const ts = now();
      const idx = input.id ? state.automations.findIndex((a) => a.id === input.id) : -1;
      const prev = idx >= 0 ? state.automations[idx]! : null;
      const task: AutomationTask = {
        id: input.id ?? `auto_${uuid().slice(0, 8)}`,
        name: input.name,
        cronExpr: input.cronExpr,
        prompt: input.prompt,
        workspaceId: input.workspaceId ?? null,
        agentProfileId: input.agentProfileId ?? null,
        model: input.model ?? null,
        enabled: input.enabled,
        lastRunAt: prev?.lastRunAt ?? null,
        nextRunAt: input.enabled ? ts + 3600_000 : null,
        lastStatus: prev?.lastStatus ?? null,
        createdAt: prev?.createdAt ?? ts,
        updatedAt: ts,
      };
      if (idx >= 0) {
        state.automations[idx] = task;
      } else {
        state.automations.unshift(task);
      }
      persistState();
      return task as T;
    }
    case 'delete_automation': {
      const id = String(args.id ?? '');
      state.automations = state.automations.filter((a) => a.id !== id);
      state.automationRuns = state.automationRuns.filter((r) => r.automationId !== id);
      persistState();
      return undefined as T;
    }
    case 'list_automation_runs': {
      const automationId = args.automationId ? String(args.automationId) : null;
      const limit = Number(args.limit ?? 50);
      return state.automationRuns
        .filter((r) => (!automationId ? true : r.automationId === automationId))
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, limit) as T;
    }
    case 'record_automation_run': {
      const input = args.input as AutomationRunInput;
      const run: AutomationRun = {
        id: input.id ?? `arun_${uuid().slice(0, 8)}`,
        automationId: input.automationId,
        status: input.status,
        startedAt: input.startedAt ?? now(),
        finishedAt: input.finishedAt ?? null,
        summary: input.summary ?? null,
        conversationId: input.conversationId ?? null,
        errorMessage: input.errorMessage ?? null,
      };
      const idx = state.automationRuns.findIndex((r) => r.id === run.id);
      if (idx >= 0) {
        state.automationRuns[idx] = run;
      } else {
        state.automationRuns.unshift(run);
      }
      const task = state.automations.find((t) => t.id === run.automationId);
      if (task) {
        task.lastRunAt = run.startedAt;
        task.lastStatus = run.status;
        task.updatedAt = now();
      }
      persistState();
      return run as T;
    }

    // ── Desktop Window & Spotlight ──────────────────────────────────────────
    case 'toggle_spotlight_window':
      return undefined as T;
    case 'promote_spotlight_to_main': {
      if (emitEvent) {
        emitEvent('spotlight-promote', {
          prompt: String(args.prompt ?? ''),
          reply: args.reply ? String(args.reply) : null,
          ...(args.model !== undefined ? { model: args.model ? String(args.model) : null } : {}),
          ...(args.thinkingEnabled !== undefined
            ? { thinkingEnabled: Boolean(args.thinkingEnabled) }
            : {}),
        });
      }
      return undefined as T;
    }
    case 'send_desktop_notification':
    case 'set_close_to_tray':
    case 'open_external_url':
    case 'save_text_file':
      return undefined as T;

    default:
      throw new Error(`[browser-fallback] 未知 Tauri 命令: ${command}`);
  }
}
