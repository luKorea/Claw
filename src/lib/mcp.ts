import { tauriInvoke } from '@/lib/tauri-bridge';

import type {
  McpCatalogEntry,
  McpPrompt,
  McpResource,
  McpResourceContent,
  McpServer,
  McpServerInput,
  McpServerStatus,
  McpServerUpdateInput,
  McpTool,
  McpToolCallInput,
  McpToolCallResult,
} from '@/types/mcp';

/** 从本机 SQLite 配置读取所有 MCP Server。 */
export async function listMcpServers(): Promise<McpServer[]> {
  return tauriInvoke<McpServer[]>('list_mcp_servers');
}

/** 创建 MCP Server 配置（支持 local-command / streamable-http / sse）。 */
export async function createMcpServer(input: McpServerInput): Promise<McpServer> {
  return tauriInvoke<McpServer>('create_mcp_server', { input });
}

/** 更新 MCP Server 配置，更新后状态会回到未测试。 */
export async function updateMcpServer(
  input: McpServerUpdateInput,
): Promise<McpServer> {
  return tauriInvoke<McpServer>('update_mcp_server', { input });
}

/** 运行 MCP Server 连接测试并刷新工具发现状态。 */
export async function testMcpServer(id: string): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('test_mcp_server', { id });
}

/** 读取当前可用于聊天的新 MCP tool 列表，默认只返回启用且已发现成功的工具。 */
export async function listMcpTools(serverId?: string): Promise<McpTool[]> {
  if (serverId) {
    return tauriInvoke<McpTool[]>('list_mcp_tools', { serverId });
  }
  return tauriInvoke<McpTool[]>('list_mcp_tools');
}

/** 调用一个 MCP runtime tool，并返回可直接放入聊天 tool_result 的标准结果。 */
export async function callMcpTool(
  input: McpToolCallInput,
): Promise<McpToolCallResult> {
  return tauriInvoke<McpToolCallResult>('call_mcp_tool', { input });
}

/** 删除一个 MCP Server 配置，并清理后端运行态缓存。 */
export async function deleteMcpServer(id: string): Promise<void> {
  await tauriInvoke('delete_mcp_server', { id });
}

/** 只切换 MCP Server 启用状态，不重写 command/env 配置。 */
export async function setMcpServerEnabled(
  id: string,
  enabled: boolean,
): Promise<McpServer> {
  return tauriInvoke<McpServer>('set_mcp_server_enabled', { id, enabled });
}

/** 重新连接 MCP Server 并刷新工具发现结果。 */
export async function refreshMcpServerTools(id: string): Promise<McpServerStatus> {
  return tauriInvoke<McpServerStatus>('refresh_mcp_server_tools', { id });
}

/** 列出指定 MCP Server 暴露的资源列表。 */
export async function listMcpResources(serverId: string): Promise<McpResource[]> {
  return tauriInvoke<McpResource[]>('list_mcp_resources', { serverId });
}

/** 读取指定 MCP 资源 URI 的正文内容。 */
export async function readMcpResource(
  serverId: string,
  uri: string,
): Promise<McpResourceContent> {
  return tauriInvoke<McpResourceContent>('read_mcp_resource', { serverId, uri });
}

/** 列出指定 MCP Server 暴露的 Prompt 模板列表。 */
export async function listMcpPrompts(serverId: string): Promise<McpPrompt[]> {
  return tauriInvoke<McpPrompt[]>('list_mcp_prompts', { serverId });
}

/** 获取展开后的 MCP Prompt 文本。 */
export async function getMcpPrompt(
  serverId: string,
  name: string,
  args?: Record<string, string>,
): Promise<string> {
  return tauriInvoke<string>('get_mcp_prompt', {
    serverId,
    name,
    arguments: args ?? null,
  });
}

/** 获取内置精选 MCP Server 安装目录。 */
export async function getMcpCatalog(): Promise<McpCatalogEntry[]> {
  return tauriInvoke<McpCatalogEntry[]>('get_mcp_catalog');
}
