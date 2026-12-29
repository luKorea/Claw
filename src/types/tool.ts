/**
 * 工具定义 (provider-agnostic, v1.1+)
 *
 * 内部统一用 OpenAI 风格的 `parameters` (JSON Schema 形态)。
 * Anthropic adapter 在转 SDK 时把 `parameters` → `input_schema`。
 *
 * 参考: https://platform.openai.com/docs/guides/function-calling
 */

export interface ToolParameters {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
}

export type ToolCategory =
  | 'filesystem'
  | 'search'
  | 'shell'
  | 'web'
  | 'knowledge'
  | 'memory'
  | 'artifact'
  | 'agent'
  | 'mcp';

export type ToolRiskCategory = 'read' | 'write' | 'shell' | 'network' | 'agent';

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema 描述工具参数 */
  parameters: ToolParameters;
  /** 工具来源: 内置 / MCP */
  source: 'builtin' | 'mcp';
  /** 工具功能分组（用于设置页与审批提示） */
  category?: ToolCategory;
  /** 风险分类（决定审批门禁行为） */
  risk?: ToolRiskCategory;
  /** 是否高风险写/执行工具 */
  dangerous?: boolean;
  /** MCP server id(仅 source === 'mcp' 时存在) */
  mcp_server_id?: string;
  /** MCP 原始工具名,UI 展示和后端路由时使用 */
  mcp_original_name?: string;
  /** MCP server 显示名,用于让用户识别工具归属 */
  mcp_server_name?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}
