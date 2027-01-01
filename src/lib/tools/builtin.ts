/**
 * 内置工具定义 (Claw 2.0 完整自主工具带)
 *
 * 工具 schema 使用 provider-agnostic 形态(`parameters` 字段,JSON Schema)。
 * 各 adapter 内部转 Anthropic `input_schema` 或 OAI `function.parameters`。
 *
 * 实际执行通过 Tauri command(路径白名单、UTF-8 文本约束、自动 Checkpoint 回滚、流式终端)。
 */

import {
  BROWSER_MUTATING_TOOLS,
  BROWSER_READ_ONLY_TOOLS,
  BROWSER_TOOLS,
} from '@/lib/agi/browser-tool-defs';
import {
  DESKTOP_MUTATING_TOOLS,
  DESKTOP_READ_ONLY_TOOLS,
  DESKTOP_TOOLS,
} from '@/lib/v4/desktop-tool-defs';
import type { ToolDefinition } from '@/types/tool';
import type { ToolApprovalRisk } from '@/types/workstation';

export { BROWSER_TOOLS, DESKTOP_TOOLS };

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: 'read_file',
    description:
      '读取本地 UTF-8 文本文件内容。只能传文件路径，目录必须改用 list_dir。支持 ~、$HOME、/home 表示当前用户主目录；文件大小上限默认 1MB。仅允许访问用户主目录、桌面、文档、下载、临时目录下的文件。',
    source: 'builtin',
    category: 'filesystem',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            '文本文件路径，不要传目录。可使用绝对路径、~/...、$HOME/...，或 /home 表示当前用户主目录。',
        },
        max_bytes: {
          type: 'integer',
          description: '最大读取字节数(默认 1048576)',
          minimum: 1,
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_dir',
    description:
      '列出指定目录下的文件和子目录。读取目录内容时使用此工具，不要用 read_file。',
    source: 'builtin',
    category: 'filesystem',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description:
            '目录路径。可使用绝对路径、~/...、$HOME/...，或 /home 表示当前用户主目录。',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description:
      '把文本内容写入本地文件(覆盖或新建)。会先创建父目录。危险操作,仅在用户明确允许时使用。',
    source: 'builtin',
    category: 'filesystem',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标文件绝对路径' },
        content: { type: 'string', description: '要写入的文本内容' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      '在本地文件中精确查找目标片段并替换为新内容，同时自动保存可一键回滚的 FileCheckpoint 并返回 diff。危险操作，需遵循工作区审批策略。',
    source: 'builtin',
    category: 'filesystem',
    risk: 'write',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标文件路径' },
        target: { type: 'string', description: '文件中待替换的精确原文片段' },
        replacement: { type: 'string', description: '替换后的新内容' },
        replace_all: {
          type: 'boolean',
          description: '是否替换所有匹配项（默认 false，仅替换首处）',
        },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'grep_search',
    description:
      '在指定目录或工作区内按文本/正则表达式检索代码行，返回匹配文件路径与行号。只读工具。',
    source: 'builtin',
    category: 'search',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '要搜索的关键词或正则表达式' },
        root_path: { type: 'string', description: '检索根目录（默认当前工作区）' },
        glob: { type: 'string', description: '可选文件 glob 过滤（如 *.ts）' },
        case_sensitive: { type: 'boolean', description: '是否区分大小写（默认 false）' },
        max_results: { type: 'integer', description: '最大返回条数（默认 50）', minimum: 1 },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'find_files',
    description:
      '按文件名或 glob 模式在工作区中快速查找文件与目录。只读工具。',
    source: 'builtin',
    category: 'search',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '文件名关键词或 glob 模式（如 *.tsx）' },
        root_path: { type: 'string', description: '检索根目录（默认当前工作区）' },
        max_results: { type: 'integer', description: '最大返回条数（默认 100）', minimum: 1 },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'run_shell',
    description:
      '在工作区或指定目录下执行本地 Shell 命令，并实时流式推送 stdout/stderr 输出到 Terminal 画布。高风险操作，必须经过审批门禁。',
    source: 'builtin',
    category: 'shell',
    risk: 'shell',
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的 Shell 命令' },
        cwd: { type: 'string', description: '工作目录（默认当前激活工作区根目录）' },
        timeout_secs: {
          type: 'integer',
          description: '超时秒数（默认 60）',
          minimum: 1,
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'web_fetch',
    description:
      '抓取指定网页 URL 的正文并清洗为结构化 Markdown 文本。只读联网工具。',
    source: 'builtin',
    category: 'web',
    risk: 'network',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '目标 http/https URL' },
        max_chars: {
          type: 'integer',
          description: '最大返回字符数（默认 20000）',
          minimum: 100,
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'web_search',
    description:
      '使用联网搜索引擎查询最新技术文档、版本发布或事实信息，返回标题、URL 与摘要。只读联网工具。',
    source: 'builtin',
    category: 'web',
    risk: 'network',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索查询词' },
        max_results: { type: 'integer', description: '最大返回条数（默认 5）', minimum: 1 },
      },
      required: ['query'],
    },
  },
  {
    name: 'kb_search',
    description:
      '在本地 SQLite FTS5 + 混合向量知识库中检索相关文档片段，用于基于私有资料的精准回答。只读工具。',
    source: 'builtin',
    category: 'knowledge',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '自然语言或关键词查询' },
        kb_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：限定知识库 ID 列表（默认使用当前激活的知识库）',
        },
        top_k: { type: 'integer', description: '返回片段数量（默认 6）', minimum: 1 },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_save',
    description:
      '将用户偏好、重要技术决策、项目事实或工作流规范保存为长期记忆，供后续会话自动注入。',
    source: 'builtin',
    category: 'memory',
    risk: 'write',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '简洁明确的记忆内容' },
        category: {
          type: 'string',
          enum: ['preference', 'fact', 'decision', 'workflow'],
          description: '记忆分类（默认 fact）',
        },
        scope: {
          type: 'string',
          enum: ['global', 'workspace'],
          description: '作用域（默认 global，有激活工作区时可设为 workspace）',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'create_artifact',
    description:
      '创建或更新一个可在右侧画布实时预览的交互式 Artifact（支持 html / react / svg / mermaid / markdown / code / csv）。',
    source: 'builtin',
    category: 'artifact',
    risk: 'read',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Artifact 标题（同名自动递增版本）' },
        kind: {
          type: 'string',
          enum: ['html', 'react', 'svg', 'mermaid', 'markdown', 'code', 'csv'],
          description: 'Artifact 渲染类型',
        },
        content: { type: 'string', description: 'Artifact 完整源码内容' },
        language: { type: 'string', description: '可选代码高亮语言标识' },
      },
      required: ['title', 'kind', 'content'],
    },
  },
  {
    name: 'spawn_subagent',
    description:
      '派生一个拥有独立上下文的子代理执行聚焦子任务（如代码调研、方案对比或单模块审查），完成后汇总结论返回主会话。',
    source: 'builtin',
    category: 'agent',
    risk: 'agent',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '清晰、自包含的子任务说明与验收标准' },
        role: { type: 'string', description: '可选：子代理角色提示（如“安全审计专家”）' },
        model: { type: 'string', description: '可选：覆盖使用的模型 ID' },
        max_rounds: {
          type: 'integer',
          description: '可选：子代理最大工具轮数（默认 8，上限 12）',
          minimum: 1,
        },
      },
      required: ['task'],
    },
  },
  ...BROWSER_TOOLS,
  ...DESKTOP_TOOLS,
];

/** 无需写入审批即可自动放行的只读/纯展示工具集合 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'list_dir',
  'grep_search',
  'find_files',
  'web_fetch',
  'web_search',
  'kb_search',
  'create_artifact',
  'spawn_subagent',
  ...BROWSER_READ_ONLY_TOOLS,
  ...DESKTOP_READ_ONLY_TOOLS,
]);

/** 文件写入、持久化修改或有页面提交副作用的浏览器交互类工具 */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'memory_save',
  ...BROWSER_MUTATING_TOOLS,
]);

/** Shell 命令执行及 OS 键鼠注入类高危工具（强制 high 风险审批） */
export const SHELL_TOOLS: ReadonlySet<string> = new Set([
  'run_shell',
  ...DESKTOP_MUTATING_TOOLS,
]);

/** 判断工具是否属于只读安全工具 */
export function isReadOnlyTool(toolName: string): boolean {
  return READ_ONLY_TOOLS.has(toolName);
}

/** 判断工具是否属于写文件/持久化/Shell 执行工具 */
export function isWriteOrShellTool(toolName: string): boolean {
  return WRITE_TOOLS.has(toolName) || SHELL_TOOLS.has(toolName);
}

/** 获取工具的审批风险等级 */
export function getToolRisk(toolName: string): ToolApprovalRisk {
  if (SHELL_TOOLS.has(toolName)) return 'high';
  if (WRITE_TOOLS.has(toolName)) return toolName === 'memory_save' ? 'low' : 'medium';
  if (READ_ONLY_TOOLS.has(toolName)) return 'low';
  // 未知工具或第三方 MCP 工具默认按 medium 处理
  return 'medium';
}

/** 过滤掉被用户禁用的内置工具 */
export function filterEnabled(disabled: readonly string[]): ToolDefinition[] {
  return BUILTIN_TOOLS.filter((t) => !disabled.includes(t.name));
}
